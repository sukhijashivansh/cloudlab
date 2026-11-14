// Data plane for ALB/NLB. The engine only stores load balancer config, so for every load
// balancer we run an HAProxy container inside the VPC's Docker network, generated from
// its listeners, rules and target groups. Listener ports are published on 127.0.0.1.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { docker, findVpcNetwork, ensureImage } from './docker.mjs';

const IMAGE = 'haproxy:2.9-alpine';
const FIRST_PORT = Number(process.env.LB_PORT_BASE || 8100);
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 10);
// Single quotes: HAProxy expands $VARS inside double quotes, which breaks regex anchors.
const q = (s) => `'${String(s ?? '').replace(/'/g, `'\\''`)}'`;
const wildcardRe = (v) => '^' + v.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$';

function matcherRe(code = '200') {
  const codes = new Set();
  for (const part of String(code).split(',')) {
    const [a, b] = part.trim().split('-').map(Number);
    for (let c = a; c <= (b || a) && codes.size < 500; c++) codes.add(c);
  }
  return `^(${[...codes].join('|')})$`;
}

export class LbPlane {
  constructor({ call, stateDir, engine }) {
    this.call = call;
    // Load balancer containers are tagged with their engine so two PocketCloud servers on one
    // machine never adopt or delete each other's.
    this.engine = engine;
    this.dir = stateDir;
    this.file = path.join(stateDir, 'lbplane.json');
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { ports: {} };
    this.status = {}; // lbArn -> { state, message, endpoints, container }
    this.health = {}; // tgArn -> { "id:port": { state, reason, description } }
    this.running = false;
    this.again = false;
  }

  start() {
    this.reconcile();
    setInterval(() => this.reconcile(), 5000);
  }

  kick() {
    clearTimeout(this.t);
    this.t = setTimeout(() => this.reconcile(), 400);
  }

  snapshot() {
    return { loadBalancers: this.status, targetHealth: this.health };
  }

  port(key) {
    if (!this.state.ports[key]) {
      const used = new Set(Object.values(this.state.ports));
      let p = FIRST_PORT;
      while (used.has(p)) p++;
      this.state.ports[key] = p;
      fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2));
    }
    return this.state.ports[key];
  }

  async reconcile() {
    if (this.running) return void (this.again = true);
    this.running = true;
    try {
      await this.reconcileOnce();
    } catch (e) {
      console.error('[lb-plane]', e.message);
    } finally {
      this.running = false;
      if (this.again) (this.again = false), this.kick();
    }
  }

  async reconcileOnce() {
    const { LoadBalancers = [] } = await this.call('elbv2', 'DescribeLoadBalancers', {});
    const res = await this.call('ec2', 'DescribeInstances', {});
    const instances = {};
    for (const r of res.Reservations || []) for (const i of r.Instances || []) instances[i.InstanceId] = i;

    const tgCache = {};
    const loadTg = async (arn) => {
      if (tgCache[arn]) return tgCache[arn];
      const [{ TargetGroups: [tg] = [] }, { TargetHealthDescriptions = [] }] = await Promise.all([
        this.call('elbv2', 'DescribeTargetGroups', { TargetGroupArns: [arn] }),
        this.call('elbv2', 'DescribeTargetHealth', { TargetGroupArn: arn }),
      ]);
      return (tgCache[arn] = { tg, targets: TargetHealthDescriptions.map((d) => d.Target) });
    };

    const containers = await docker.listContainers({ all: true, filters: { label: [`cloudlab.engine=${this.engine}`] } });
    const live = new Set();
    const newStatus = {};
    const backendMap = {}; // haproxy backend name -> tgArn
    const health = {};

    for (const lb of LoadBalancers) {
      const name = `cloudlab-lb-${lb.LoadBalancerName}`;
      live.add(name);
      const st = (newStatus[lb.LoadBalancerArn] = { state: 'provisioning', endpoints: [], container: name });
      try {
        const { Listeners = [] } = await this.call('elbv2', 'DescribeListeners', { LoadBalancerArn: lb.LoadBalancerArn });
        const isAlb = lb.Type === 'application';
        const lines = [
          'global', '  log stdout format raw local0', '',
          'defaults', '  log global', '  timeout connect 3s', '  timeout client 60s', '  timeout server 60s',
          isAlb ? '  option httplog' : '  option tcplog', '',
          'frontend stats', '  mode http', '  bind :8404', '  stats enable', '  stats uri /stats', '  stats refresh 5s', '',
        ];
        const backends = {};
        const ports = { 8404: this.port(`${lb.LoadBalancerArn}#stats`) };

        const backendFor = async (action, mode) => {
          if (action.Type === 'forward') {
            const tgArn = action.TargetGroupArn || action.ForwardConfig?.TargetGroups?.[0]?.TargetGroupArn;
            const bname = `tg_${hash(tgArn)}`;
            if (backends[bname]) return bname;
            const { tg, targets } = await loadTg(tgArn);
            backendMap[bname] = tgArn;
            const b = [`backend ${bname}`, `  mode ${mode}`, '  balance roundrobin'];
            const hcPort = tg.HealthCheckPort && tg.HealthCheckPort !== 'traffic-port' ? ` port ${tg.HealthCheckPort}` : '';
            if (tg.HealthCheckProtocol?.startsWith('HTTP')) {
              b.push(`  option httpchk GET ${tg.HealthCheckPath || '/'}`, `  http-check expect rstatus ${q(matcherRe(tg.Matcher?.HttpCode))}`);
            }
            const inter = (tg.HealthCheckIntervalSeconds || 30) * 1000;
            for (const t of targets) {
              let ip = t.Id;
              if (tg.TargetType === 'instance') {
                const inst = instances[t.Id];
                if (inst?.State?.Name !== 'running') continue;
                ip = inst.PrivateIpAddress;
              }
              const port = t.Port || tg.Port;
              b.push(`  server ${t.Id}_${port} ${ip}:${port} check inter ${inter} rise ${tg.HealthyThresholdCount || 5} fall ${tg.UnhealthyThresholdCount || 2}${hcPort} init-addr none`);
            }
            backends[bname] = b.join('\n');
            return bname;
          }
          const bname = `act_${hash(JSON.stringify(action))}`;
          if (action.Type === 'fixed-response') {
            const f = action.FixedResponseConfig || {};
            backends[bname] = [`backend ${bname}`, '  mode http',
              `  http-request return status ${f.StatusCode || 200} content-type ${q(f.ContentType || 'text/plain')} string ${q(f.MessageBody || '')}`].join('\n');
          } else if (action.Type === 'redirect') {
            const r = action.RedirectConfig || {};
            const sub = (v, d) => (v || d).replace('#{host}', '%[req.hdr(host),field(1,:)]').replace('#{path}', '%[path]').replace('#{port}', '%[dst_port]').replace('#{query}', '%[query]').replace('#{protocol}', 'http');
            const proto = (r.Protocol && r.Protocol !== '#{protocol}' ? r.Protocol : 'http').toLowerCase();
            const port = r.Port && r.Port !== '#{port}' ? `:${r.Port}` : '';
            const loc = `${proto}://${sub(r.Host, '#{host}')}${port}${sub(r.Path, '#{path}')}${r.Query ? '?' + sub(r.Query, '') : ''}`;
            backends[bname] = [`backend ${bname}`, '  mode http', `  http-request redirect location ${loc} code ${r.StatusCode === 'HTTP_302' ? 302 : 301}`].join('\n');
          } else return null;
          return bname;
        };

        for (const l of Listeners) {
          if (l.Protocol === 'UDP' || l.Protocol === 'TCP_UDP') continue;
          const mode = isAlb ? 'http' : 'tcp';
          const f = [`frontend l_${l.Port}`, `  mode ${mode}`, `  bind :${l.Port}`];
          if (isAlb) f.push('  http-request set-header X-Forwarded-For %[src]', `  http-request set-header X-Forwarded-Port ${l.Port}`);
          if (isAlb) {
            const { Rules = [] } = await this.call('elbv2', 'DescribeRules', { ListenerArn: l.ListenerArn });
            const sorted = Rules.filter((r) => !r.IsDefault).sort((a, b) => Number(a.Priority) - Number(b.Priority));
            for (const r of sorted) {
              const acls = [];
              for (const c of r.Conditions || []) {
                const an = `r${r.Priority}_${acls.length}`;
                if (c.Field === 'path-pattern') {
                  const vals = c.PathPatternConfig?.Values || c.Values || [];
                  f.push(`  acl ${an} path -m reg ${vals.map((v) => q(wildcardRe(v))).join(' ')}`);
                } else if (c.Field === 'host-header') {
                  const vals = c.HostHeaderConfig?.Values || c.Values || [];
                  f.push(`  acl ${an} req.hdr(host),field(1,:) -m reg -i ${vals.map((v) => q(wildcardRe(v))).join(' ')}`);
                } else if (c.Field === 'http-request-method') {
                  f.push(`  acl ${an} method ${(c.HttpRequestMethodConfig?.Values || []).join(' ')}`);
                } else if (c.Field === 'http-header') {
                  const h = c.HttpHeaderConfig || {};
                  f.push(`  acl ${an} req.hdr(${h.HttpHeaderName}) -m reg -i ${(h.Values || []).map((v) => q(wildcardRe(v))).join(' ')}`);
                } else if (c.Field === 'source-ip') {
                  f.push(`  acl ${an} src ${(c.SourceIpConfig?.Values || []).join(' ')}`);
                } else continue;
                acls.push(an);
              }
              const b = await backendFor(r.Actions?.find((a) => a.Type !== 'authenticate-oidc') || {}, mode);
              if (b && acls.length) f.push(`  use_backend ${b} if ${acls.join(' ')}`);
            }
          }
          const def = await backendFor(l.DefaultActions?.[0] || {}, mode);
          if (def) f.push(`  default_backend ${def}`);
          lines.push(f.join('\n'), '');
          ports[l.Port] = this.port(l.ListenerArn);
          st.endpoints.push({ port: l.Port, protocol: l.Protocol, hostPort: ports[l.Port], url: `${isAlb ? 'http' : 'tcp'}://localhost:${ports[l.Port]}` });
        }
        lines.push(...Object.values(backends).flatMap((b) => [b, '']));
        const cfg = lines.join('\n');

        const net = await findVpcNetwork(lb.VpcId);
        if (!net) {
          st.state = 'waiting';
          st.message = `No Docker network yet for ${lb.VpcId}. It appears once an instance has been launched in this VPC.`;
          continue;
        }
        const dir = path.join(this.dir, 'lb', lb.LoadBalancerName);
        fs.mkdirSync(dir, { recursive: true });
        const cfgFile = path.join(dir, 'haproxy.cfg');
        const portsKey = JSON.stringify(ports) + net.Name;
        const existing = containers.find((c) => c.Names[0] === `/${name}`);
        const cfgChanged = !fs.existsSync(cfgFile) || fs.readFileSync(cfgFile, 'utf8') !== cfg;
        if (cfgChanged) fs.writeFileSync(cfgFile, cfg);

        if (existing && existing.Labels['cloudlab.ports'] !== portsKey) {
          await docker.getContainer(existing.Id).remove({ force: true });
        }
        if (!existing || existing.Labels['cloudlab.ports'] !== portsKey) {
          await ensureImage(IMAGE);
          // A container left with this name by an older version would block the create.
          if (!existing) await docker.getContainer(name).remove({ force: true }).catch(() => {});
          const exposed = {}, bindings = {};
          for (const [cp, hp] of Object.entries(ports)) {
            exposed[`${cp}/tcp`] = {};
            bindings[`${cp}/tcp`] = [{ HostIp: '127.0.0.1', HostPort: String(hp) }];
          }
          const c = await docker.createContainer({
            name, Image: IMAGE, User: 'root',
            Labels: { 'cloudlab.lb': lb.LoadBalancerArn, 'cloudlab.ports': portsKey, 'cloudlab.engine': this.engine },
            ExposedPorts: exposed,
            HostConfig: { PortBindings: bindings, Binds: [`${dir}:/usr/local/etc/haproxy:ro`], NetworkMode: net.Name, RestartPolicy: { Name: 'unless-stopped' } },
          });
          await c.start();
        } else if (cfgChanged || existing.State !== 'running') {
          await docker.getContainer(existing.Id).restart({ t: 0 });
        }
        st.state = 'active';
        st.statsUrl = `http://localhost:${ports[8404]}/stats`;
        await this.readHealth(ports[8404], backendMap, health);
      } catch (e) {
        st.state = 'failed';
        st.message = e.message;
      }
    }

    for (const c of containers) {
      if (!live.has(c.Names[0].slice(1))) await docker.getContainer(c.Id).remove({ force: true }).catch(() => {});
    }
    this.status = newStatus;
    this.health = health;
  }

  async readHealth(statsPort, backendMap, health) {
    let csv;
    try {
      csv = await (await fetch(`http://127.0.0.1:${statsPort}/stats;csv`, { signal: AbortSignal.timeout(1500) })).text();
    } catch {
      return; // container still starting
    }
    const [head, ...rows] = csv.trim().split('\n');
    const cols = head.replace(/^# /, '').split(',');
    const ix = (n) => cols.indexOf(n);
    for (const row of rows) {
      const v = row.split(',');
      const tgArn = backendMap[v[ix('pxname')]];
      const sv = v[ix('svname')];
      if (!tgArn || sv === 'BACKEND' || sv === 'FRONTEND') continue;
      const key = sv.replace(/_(\d+)$/, ':$1');
      const status = v[ix('status')] || '';
      const desc = `${v[ix('check_status')] || ''} ${v[ix('check_desc')] || ''}`.trim();
      const h = (health[tgArn] ||= {});
      if (status === 'UP') h[key] = { state: 'healthy' };
      else if (/^DOWN \d|^UP \d/.test(status)) h[key] = { state: status.startsWith('UP') ? 'healthy' : 'initial', reason: 'Elb.InitialHealthChecking', description: desc };
      else if (status.startsWith('DOWN')) h[key] = { state: 'unhealthy', reason: 'Target.FailedHealthChecks', description: desc || 'Health checks failed' };
      else if (status === 'MAINT') h[key] = { state: 'draining' };
      else h[key] = { state: 'initial', reason: 'Elb.RegistrationInProgress' };
    }
  }
}
