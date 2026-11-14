// Data plane for RDS and DocumentDB. The engine runs every database as a container on a
// Docker network the host can't reach, so for each one we run a small HAProxy TCP forwarder
// on that network and publish it on 127.0.0.1. Ports start near the engine's usual port
// (Postgres 15432, MySQL 13306, ...) so a localhost endpoint is easy to recognise.
import fs from 'node:fs';
import path from 'node:path';
import { docker, ensureImage } from './docker.mjs';

const IMAGE = 'haproxy:2.9-alpine';
const BASE = { 5432: 15432, 3306: 13306, 27017: 27117, 1433: 11433 };
const SERVICES = ['rds', 'docdb'];

export class DbPlane {
  constructor({ stateDir, engine }) {
    // Forwarders are tagged with their engine so two PocketCloud servers never touch each other's.
    this.engine = engine;
    this.dir = stateDir;
    this.file = path.join(stateDir, 'dbplane.json');
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : { ports: {} };
    this.status = {}; // "service:resourceId" -> { state, host, port, message }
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
    return this.status;
  }

  port(key, dbPort) {
    if (!this.state.ports[key]) {
      const used = new Set(Object.values(this.state.ports));
      let p = BASE[dbPort] || 19000;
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
      console.error('[db-plane]', e.message);
    } finally {
      this.running = false;
      if (this.again) (this.again = false), this.kick();
    }
  }

  async reconcileOnce() {
    const all = await docker.listContainers({ all: true });
    const dbs = all.filter((c) => SERVICES.includes(c.Labels['io.cloudlab.service']) && c.Labels['io.cloudlab.resource-id']);
    const forwarders = all.filter((c) => c.Labels['cloudlab.db'] && c.Labels['cloudlab.engine'] === this.engine);
    const status = {};
    const live = new Set();

    for (const db of dbs) {
      const key = `${db.Labels['io.cloudlab.service']}:${db.Labels['io.cloudlab.resource-id']}`;
      const dbPort = db.Ports.find((p) => BASE[p.PrivatePort])?.PrivatePort || db.Ports[0]?.PrivatePort;
      const [netName, net] = Object.entries(db.NetworkSettings?.Networks || {})[0] || [];
      const st = (status[key] = { state: 'pending', host: 'localhost', port: this.port(key, dbPort) });
      if (db.State !== 'running' || !dbPort || !net?.IPAddress) {
        st.state = db.State === 'running' ? 'pending' : 'stopped';
        st.message = 'Waiting for the database to start.';
        continue;
      }
      const name = `cloudlab-db-${key.replace(/[^a-zA-Z0-9_.-]/g, '-')}`;
      live.add(name);
      try {
        const cfg = [
          'global', '  log stdout format raw local0', '',
          'defaults', '  mode tcp', '  timeout connect 5s', '  timeout client 1h', '  timeout server 1h', '',
          `frontend db`, `  bind :${dbPort}`, '  default_backend db', '',
          'backend db', `  server db ${net.IPAddress}:${dbPort}`, '',
        ].join('\n');
        const dir = path.join(this.dir, 'db', key.replace(/[^a-zA-Z0-9_.-]/g, '-'));
        fs.mkdirSync(dir, { recursive: true });
        const cfgFile = path.join(dir, 'haproxy.cfg');
        const cfgChanged = !fs.existsSync(cfgFile) || fs.readFileSync(cfgFile, 'utf8') !== cfg;
        if (cfgChanged) fs.writeFileSync(cfgFile, cfg);

        const want = `${st.port}/${netName}`;
        const existing = forwarders.find((c) => c.Names[0] === `/${name}`);
        if (existing && existing.Labels['cloudlab.ports'] !== want) await docker.getContainer(existing.Id).remove({ force: true });
        if (!existing || existing.Labels['cloudlab.ports'] !== want) {
          await ensureImage(IMAGE);
          if (!existing) await docker.getContainer(name).remove({ force: true }).catch(() => {});
          const c = await docker.createContainer({
            name, Image: IMAGE, User: 'root',
            Labels: { 'cloudlab.db': key, 'cloudlab.ports': want, 'cloudlab.engine': this.engine },
            ExposedPorts: { [`${dbPort}/tcp`]: {} },
            HostConfig: {
              PortBindings: { [`${dbPort}/tcp`]: [{ HostIp: '127.0.0.1', HostPort: String(st.port) }] },
              Binds: [`${dir}:/usr/local/etc/haproxy:ro`], NetworkMode: netName, RestartPolicy: { Name: 'unless-stopped' },
            },
          });
          await c.start();
        } else if (cfgChanged || existing.State !== 'running') {
          await docker.getContainer(existing.Id).restart({ t: 0 });
        }
        st.state = 'active';
        delete st.message;
      } catch (e) {
        st.state = 'failed';
        st.message = e.message;
      }
    }

    for (const c of forwarders) {
      if (!live.has(c.Names[0].slice(1))) await docker.getContainer(c.Id).remove({ force: true }).catch(() => {});
    }
    this.status = status;
  }
}
