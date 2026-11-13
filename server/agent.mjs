// Per-instance fix-ups for EC2 instance containers.
//
// The engine serves instance metadata through a socat proxy bound to 169.254.169.254:80 inside
// each instance. That socket blocks any web server listening on 0.0.0.0:80 (e.g. a default
// nginx), which makes ALB practice impossible. Once the proxy is up we replace it with an
// equivalent iptables DNAT rule (run from a helper container in the instance's network
// namespace) so metadata keeps working and port 80 is free.
import fs from 'node:fs';
import tar from 'tar-stream';
import { docker, ensureImage } from './docker.mjs';

const guestFile = (name) => fs.readFileSync(new URL(`./guest/${name}`, import.meta.url));

async function putFile(container, dir, name, data, mode = 0o755) {
  const pack = tar.pack();
  pack.entry({ name, mode }, data);
  pack.finalize();
  const chunks = [];
  for await (const c of pack) chunks.push(c);
  await container.putArchive(Buffer.concat(chunks), { path: dir });
}

const HELPER = 'cloudlab-netns:1';

async function ensureHelper() {
  try {
    await docker.getImage(HELPER).inspect();
    return;
  } catch {}
  await ensureImage('alpine:3.21');
  const c = await docker.createContainer({ Image: 'alpine:3.21', Cmd: ['apk', 'add', '-q', '--no-cache', 'iptables'] });
  await c.start();
  await c.wait();
  await c.commit({ repo: 'cloudlab-netns', tag: '1' });
  await c.remove();
}

async function exec(container, cmd) {
  const e = await container.exec({ Cmd: ['sh', '-c', cmd], AttachStdout: true, AttachStderr: true });
  const stream = await e.start({});
  const chunks = [];
  await new Promise((res) => {
    stream.on('data', (d) => chunks.push(d));
    stream.on('end', res);
  });
  const { ExitCode } = await e.inspect();
  // strip docker stream headers
  const buf = Buffer.concat(chunks);
  let out = '';
  for (let i = 0; i + 8 <= buf.length; ) {
    const len = buf.readUInt32BE(i + 4);
    out += buf.subarray(i + 8, i + 8 + len).toString();
    i += 8 + len;
  }
  return { code: ExitCode, out: out.trim() };
}

export class InstanceAgent {
  constructor() {
    this.fixed = new Map(); // container id -> StartedAt (metadata fix done)
    this.guest = new Map(); // container id -> StartedAt (guest setup done)
    this.busy = new Set();
  }

  start() {
    ensureHelper().catch((e) => console.error('[agent] helper image:', e.message));
    setInterval(() => this.tick().catch((e) => console.error('[agent]', e.message)), 2000);
  }

  async tick() {
    const list = await docker.listContainers({ filters: { label: ['io.cloudlab.service=ec2'], status: ['running'] } });
    for (const c of list) {
      const iid = c.Labels['io.cloudlab.resource-id'];
      if (!iid?.startsWith('i-') || this.busy.has(c.Id)) continue;
      const info = await docker.getContainer(c.Id).inspect();
      const started = info.State.StartedAt;
      if (this.fixed.get(c.Id) === started && this.guest.get(c.Id) === started) continue;
      this.busy.add(c.Id);
      (async () => {
        if (this.guest.get(c.Id) !== started && (await this.setupGuest(c.Id, info))) this.guest.set(c.Id, started);
        if (this.fixed.get(c.Id) !== started && (await this.fix(c.Id, info))) this.fixed.set(c.Id, started);
      })()
        .catch((e) => console.error(`[agent] ${iid}:`, e.message))
        .finally(() => this.busy.delete(c.Id));
    }
  }

  /** Make the container feel like an EC2 host: systemctl works, hostname is ip-a-b-c-d. */
  async setupGuest(id, info) {
    const ct = docker.getContainer(id);
    const iid = info.Config.Labels['io.cloudlab.resource-id'];
    const vpcNet = Object.entries(info.NetworkSettings.Networks || {}).find(([name]) => name.startsWith('cloudlab-aws-vpc-'));
    const ip = vpcNet?.[1]?.IPAddress;
    const host = ip ? `ip-${ip.replace(/\./g, '-')}` : '';
    // Reaper first, so services started by user data are parented correctly.
    const arch = /aarch64|arm64/.test((await exec(ct, 'uname -m')).out) ? 'arm64' : 'amd64';
    await exec(ct, 'mkdir -p /usr/local/sbin /usr/local/bin');
    await putFile(ct, '/usr/local/sbin', 'cloudlab-init', guestFile(`bin/cloudlab-init-${arch}`));
    if ((await exec(ct, 'test -S /run/cloudlab-init.sock && /usr/local/sbin/cloudlab-init run true')).code !== 0) {
      const d = await ct.exec({ Cmd: ['/usr/local/sbin/cloudlab-init', 'daemon'], AttachStdout: false, AttachStderr: false });
      await d.start({ Detach: true });
      for (let i = 0; i < 20 && (await exec(ct, 'test -S /run/cloudlab-init.sock')).code !== 0; i++) await new Promise((r) => setTimeout(r, 100));
    }
    await putFile(ct, '/usr/local/bin', 'systemctl', guestFile('systemctl.sh'));
    if ((await exec(ct, 'test -x /usr/sbin/service || test -x /sbin/service')).code === 0) await putFile(ct, '/usr/local/sbin', 'service', guestFile('service.sh'));
    const script = [
      ...(host ? [
        `hostname ${host} 2>/dev/null && echo ${host} > /etc/hostname`,
        `grep -q ' ${host}$' /etc/hosts || echo '${ip} ${host}.ec2.internal ${host}' >> /etc/hosts`,
      ] : []),
    ].join('\n');
    const r = await exec(ct, script || 'true');
    if (r.code !== 0) throw new Error(`guest setup failed: ${r.out}`);
    console.log(`[agent] ${iid}: guest ready (init reaper, systemctl${host ? `, hostname ${host}` : ''})`);
    return true;
  }

  async fix(id, info) {
    const ct = docker.getContainer(id);
    const iid = info.Config.Labels['io.cloudlab.resource-id'];
    // Not bootstrapped yet: retry on the next tick. Proxy already gone: nothing to do.
    const pid = (await exec(ct, 'cat /tmp/cloudlab-imds-proxy.pid 2>/dev/null')).out;
    if (!/^\d+$/.test(pid)) return false;
    if ((await exec(ct, `kill -0 ${pid}`)).code !== 0) return true;
    const env = Object.fromEntries((info.Config.Env || []).map((e) => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    const target = new URL(env.AWS_EC2_METADATA_SERVICE_ENDPOINT || '').host;
    if (!target) return false;
    const [host, port] = target.split(':');
    await ensureHelper();
    const rules = [
      `-t nat -C OUTPUT -d 169.254.169.254/32 -p tcp --dport 80 -j DNAT --to-destination ${host}:${port} 2>/dev/null || iptables -t nat -A OUTPUT -d 169.254.169.254/32 -p tcp --dport 80 -j DNAT --to-destination ${host}:${port}`,
      `-t nat -C POSTROUTING -d ${host}/32 -p tcp --dport ${port} -j MASQUERADE 2>/dev/null || iptables -t nat -A POSTROUTING -d ${host}/32 -p tcp --dport ${port} -j MASQUERADE`,
    ];
    const helper = await docker.createContainer({
      Image: HELPER,
      Cmd: ['sh', '-c', rules.map((r) => `iptables ${r}`).join(' && ')],
      HostConfig: { NetworkMode: `container:${id}`, CapAdd: ['NET_ADMIN'], AutoRemove: true },
    });
    await helper.start();
    const { StatusCode } = await helper.wait();
    if (StatusCode !== 0) throw new Error(`iptables helper exited ${StatusCode}`);
    await exec(ct, `kill ${pid}; sleep 0.3`);
    const check = await exec(ct, 'curl -s -m 3 http://169.254.169.254/latest/meta-data/instance-id || wget -qO- -T 3 http://169.254.169.254/latest/meta-data/instance-id');
    if (check.out !== iid) throw new Error(`metadata check failed after fix: ${check.out}`);
    console.log(`[agent] ${iid}: metadata moved to iptables, port 80 is free`);
    return true;
  }
}
