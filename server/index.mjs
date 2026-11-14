import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import * as EC2 from '@aws-sdk/client-ec2';
import * as ELB from '@aws-sdk/client-elastic-load-balancing-v2';
import * as NFW from '@aws-sdk/client-network-firewall';
import * as RDS from '@aws-sdk/client-rds';
import * as DOCDB from '@aws-sdk/client-docdb';
import { docker, findInstanceContainer } from './docker.mjs';
import { LbPlane } from './lbplane.mjs';
import { DbPlane } from './dbplane.mjs';
import { InstanceAgent } from './agent.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 4600);
const ENDPOINT = process.env.ENGINE_ENDPOINT || 'http://localhost:4566';
const REGION = process.env.AWS_REGION || 'us-east-1';

const cfg = { endpoint: ENDPOINT, region: REGION, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } };
const services = {
  ec2: { client: new EC2.EC2Client(cfg), mod: EC2 },
  elbv2: { client: new ELB.ElasticLoadBalancingV2Client(cfg), mod: ELB },
  'network-firewall': { client: new NFW.NetworkFirewallClient(cfg), mod: NFW },
  rds: { client: new RDS.RDSClient(cfg), mod: RDS },
  docdb: { client: new DOCDB.DocDBClient(cfg), mod: DOCDB },
};

// Practice guard-rail: nothing bigger than t3.small (2 vCPU / 2 GiB).
export const ALLOWED_TYPES = ['t2.nano', 't2.micro', 't2.small', 't3.nano', 't3.micro', 't3.small', 't3a.nano', 't4g.micro', 't4g.small'];

// Databases: small classes only, and storage capped like EBS volumes.
export const ALLOWED_DB_CLASSES = ['db.t3.micro', 'db.t3.small', 'db.t3.medium', 'db.t4g.micro', 'db.t4g.small', 'db.t4g.medium'];

function guardDb(input) {
  if (input.DBInstanceClass && !ALLOWED_DB_CLASSES.includes(input.DBInstanceClass)) {
    throw Object.assign(new Error(`Instance class ${input.DBInstanceClass} exceeds the lab limit (max db.t3.medium).`), { name: 'LabLimit' });
  }
  if (input.AllocatedStorage > 30) throw Object.assign(new Error('Lab limit: database storage up to 30 GiB.'), { name: 'LabLimit' });
}

function guard(service, op, input) {
  if (service === 'rds' || service === 'docdb') return guardDb(input);
  if (service !== 'ec2') return;
  if (op === 'RunInstances') {
    const t = input.InstanceType || 't3.micro';
    if (!ALLOWED_TYPES.includes(t)) throw Object.assign(new Error(`Instance type ${t} exceeds the lab limit (max t3.small).`), { name: 'LabLimit' });
    if ((input.MaxCount || 1) > 5) throw Object.assign(new Error('Lab limit: at most 5 instances per launch.'), { name: 'LabLimit' });
  }
  if (op === 'ModifyInstanceAttribute' && input.InstanceType?.Value && !ALLOWED_TYPES.includes(input.InstanceType.Value)) {
    throw Object.assign(new Error(`Instance type ${input.InstanceType.Value} exceeds the lab limit (max t3.small).`), { name: 'LabLimit' });
  }
}

export async function call(service, op, input = {}) {
  const s = services[service];
  if (!s) throw new Error(`Unknown service ${service}`);
  const Cmd = s.mod[`${op}Command`];
  if (!Cmd) throw new Error(`Unknown operation ${service}:${op}`);
  guard(service, op, input);
  const out = await s.client.send(new Cmd(input));
  delete out.$metadata;
  return out;
}

const STATE_DIR = process.env.CLOUDLAB_STATE_DIR || path.join(ROOT, '.state');
fs.mkdirSync(STATE_DIR, { recursive: true });
const lbPlane = new LbPlane({ call, stateDir: STATE_DIR, engine: ENDPOINT });
const dbPlane = new DbPlane({ stateDir: STATE_DIR, engine: ENDPOINT });

const app = express();
app.use(express.json({ limit: '2mb' }));

app.post('/api/call', async (req, res) => {
  const { service, op, input } = req.body || {};
  try {
    const out = await call(service, op, input);
    if (!/^(Describe|List|Get)/.test(op)) (service === 'rds' || service === 'docdb' ? dbPlane : lbPlane).kick();
    res.json(out);
  } catch (e) {
    res.status(400).json({ error: e.name || 'Error', message: e.message });
  }
});

app.get('/api/meta', (_req, res) => res.json({ region: REGION, endpoint: ENDPOINT, allowedTypes: ALLOWED_TYPES, allowedDbClasses: ALLOWED_DB_CLASSES }));

app.get('/api/lb-plane', (_req, res) => res.json(lbPlane.snapshot()));

app.get('/api/db-plane', (_req, res) => res.json(dbPlane.snapshot()));

app.get('/api/instance-stats/:id', async (req, res) => {
  try {
    const c = await findInstanceContainer(req.params.id);
    if (!c) return res.json({ running: false });
    const s = await docker.getContainer(c.Id).stats({ stream: false });
    const cpuDelta = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats.cpu_usage?.total_usage || 0);
    const sysDelta = s.cpu_stats.system_cpu_usage - (s.precpu_stats.system_cpu_usage || 0);
    const cpus = s.cpu_stats.online_cpus || 1;
    const nets = Object.values(s.networks || {});
    res.json({
      running: true,
      cpuPct: sysDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0,
      memUsed: s.memory_stats.usage || 0,
      memLimit: s.memory_stats.limit || 0,
      netRx: nets.reduce((a, n) => a + n.rx_bytes, 0),
      netTx: nets.reduce((a, n) => a + n.tx_bytes, 0),
    });
  } catch (e) {
    res.status(400).json({ error: e.name, message: e.message });
  }
});

app.get('/api/instance-ssh/:id', async (req, res) => {
  try {
    const c = await findInstanceContainer(req.params.id);
    const port = c?.Ports?.find((p) => p.PrivatePort === 22 && p.PublicPort)?.PublicPort;
    res.json({ port: port || null });
  } catch (e) {
    res.status(400).json({ error: e.name, message: e.message });
  }
});

app.get('/api/instance-logs/:id', async (req, res) => {
  try {
    const c = await findInstanceContainer(req.params.id);
    if (!c) return res.type('text').send('(no console output: instance container not found)');
    const buf = await docker.getContainer(c.Id).logs({ stdout: true, stderr: true, tail: 400 });
    // strip docker multiplexing headers
    const out = [];
    for (let i = 0; i + 8 <= buf.length;) {
      const len = buf.readUInt32BE(i + 4);
      out.push(buf.subarray(i + 8, i + 8 + len).toString());
      i += 8 + len;
    }
    res.type('text').send(out.join('') || '(empty)');
  } catch (e) {
    res.status(400).type('text').send(e.message);
  }
});

const dist = path.join(ROOT, 'dist');
if (fs.existsSync(dist)) {
  // Hashed bundles cache forever; index.html must always revalidate so a rebuild is picked up.
  app.use('/assets', express.static(path.join(dist, 'assets'), { immutable: true, maxAge: '1y', fallthrough: false }));
  app.use(express.static(dist, { index: false }));
  app.get(/^(?!\/api|\/ws|\/assets).*/, (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, 'index.html'));
  });
}

const server = http.createServer(app);

// Browser terminal ("EC2 Instance Connect") — docker exec into the instance container.
const wss = new WebSocketServer({ server, path: '/ws/terminal' });
wss.on('connection', async (ws, req) => {
  const id = new URL(req.url, 'http://x').searchParams.get('instance');
  try {
    const c = await findInstanceContainer(id);
    if (!c || c.State !== 'running') throw new Error(`Instance ${id} is not running.`);
    const exec = await docker.getContainer(c.Id).exec({
      Cmd: ['/bin/sh', '-c', 'cd ~; export TERM=xterm-256color; if command -v bash >/dev/null; then exec bash -l; else exec sh -l; fi'],
      AttachStdin: true, AttachStdout: true, AttachStderr: true, Tty: true,
      Env: [`PS1=\\[\\e[1;32m\\]\\u@${id}\\[\\e[0m\\]:\\[\\e[1;34m\\]\\w\\[\\e[0m\\]\\$ `],
    });
    const stream = await exec.start({ hijack: true, stdin: true, Tty: true });
    stream.on('data', (d) => ws.readyState === 1 && ws.send(d));
    stream.on('end', () => ws.close());
    ws.on('message', (m) => {
      const s = m.toString();
      if (s.startsWith('\x00resize:')) {
        const [cols, rows] = s.slice(8).split('x').map(Number);
        exec.resize({ w: cols, h: rows }).catch(() => {});
      } else stream.write(m);
    });
    ws.on('close', () => stream.end());
  } catch (e) {
    ws.send(`\r\n\x1b[31m${e.message}\x1b[0m\r\n`);
    ws.close();
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`PocketCloud console  → http://localhost:${PORT}`);
  console.log(`AWS API engine    → ${ENDPOINT}`);
  lbPlane.start();
  dbPlane.start();
  new InstanceAgent().start();
});
