// Per-instance fix-ups for Floci EC2 containers.
//
// Floci serves instance metadata through a socat proxy bound to 169.254.169.254:80 inside
// each instance. That socket blocks any web server listening on 0.0.0.0:80 (e.g. a default
// nginx), which makes ALB practice impossible. Once the proxy is up we replace it with an
// equivalent iptables DNAT rule (run from a helper container in the instance's network
// namespace) so metadata keeps working and port 80 is free.
import { docker, ensureImage } from './docker.mjs';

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
    this.fixed = new Map(); // container id -> StartedAt
    this.busy = new Set();
  }

  start() {
    ensureHelper().catch((e) => console.error('[agent] helper image:', e.message));
    setInterval(() => this.tick().catch((e) => console.error('[agent]', e.message)), 2000);
  }

  async tick() {
    const list = await docker.listContainers({ filters: { label: ['io.floci.service=ec2'], status: ['running'] } });
    for (const c of list) {
      const iid = c.Labels['io.floci.resource-id'];
      if (!iid?.startsWith('i-') || this.busy.has(c.Id)) continue;
      const info = await docker.getContainer(c.Id).inspect();
      if (this.fixed.get(c.Id) === info.State.StartedAt) continue;
      this.busy.add(c.Id);
      this.fix(c.Id, info)
        .then((ok) => ok && this.fixed.set(c.Id, info.State.StartedAt))
        .catch((e) => console.error(`[agent] ${iid}:`, e.message))
        .finally(() => this.busy.delete(c.Id));
    }
  }

  async fix(id, info) {
    const ct = docker.getContainer(id);
    const iid = info.Config.Labels['io.floci.resource-id'];
    // Not bootstrapped yet: retry on the next tick. Proxy already gone: nothing to do.
    const pid = (await exec(ct, 'cat /tmp/floci-imds-proxy.pid 2>/dev/null')).out;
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
