// PocketCloud desktop app: finds a container runtime, asks once for permission to use it, starts
// the PocketCloud engine and the console server, then shows the console in a window.
import { app, BrowserWindow, dialog, ipcMain, Menu, shell } from 'electron';
import Docker from 'dockerode';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CHECKOUT_URL, License } from './license.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// The engine ships with the app and is tagged with its version, so an app update brings its engine along.
const ENGINE_IMAGE = `cloudlab/engine:${app.getVersion()}`;
const ENGINE_NAME = 'cloudlab-engine';
const home = (p) => p.replace(/^~/, os.homedir());

const WINDOWS = process.platform === 'win32';
const MAC = process.platform === 'darwin';
// Docker Desktop and Rancher Desktop both serve the same named pipe on Windows.
const RUNTIMES = WINDOWS ? [['Docker Desktop', '//./pipe/docker_engine']] : [
  ['Docker Desktop', '~/.docker/run/docker.sock'],
  ['OrbStack', '~/.orbstack/run/docker.sock'],
  ['Colima', '~/.colima/default/docker.sock'],
  ['Rancher Desktop', '~/.rd/docker.sock'],
  ['Docker', '/var/run/docker.sock'],
];

let win;
let docker;
let runtime;
let consoleUrl;
let engineEndpoint;
let license;
let trialDaysLeft = null;

/* ---------------- settings ---------------- */

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
const writeSettings = (s) => { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); };

/* ---------------- helpers ---------------- */

const t0 = Date.now();
const send = (state) => {
  console.log(`[boot +${((Date.now() - t0) / 1000).toFixed(1)}s] ${state.step}${state.detail ? `: ${state.detail}` : ''}`);
  if (win && !win.isDestroyed()) win.webContents.send('state', state);
};

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

async function freePort(from) {
  for (let p = from; p < from + 200; p++) if (await portFree(p)) return p;
  throw new Error(`No free port near ${from}`);
}

function get(url) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => (req.destroy(), resolve(null)));
  });
}

async function waitFor(check, timeoutMs, label) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${label} did not start in time`);
}

/* ---------------- steps ---------------- */

async function findRuntime() {
  const candidates = [];
  const host = process.env.DOCKER_HOST;
  if (host?.startsWith('unix://')) candidates.push(['Docker', host.slice(7)]);
  if (host?.startsWith('npipe://')) candidates.push(['Docker', host.slice(8).replace(/\\/g, '/')]);
  candidates.push(...RUNTIMES.map(([n, p]) => [n, home(p)]));
  for (const [name, socketPath] of candidates) {
    // A named pipe can't be stat'ed reliably, so on Windows the ping decides.
    if (!WINDOWS && !fs.existsSync(socketPath)) continue;
    const d = new Docker({ socketPath });
    try {
      await d.ping();
      return { name, socketPath, docker: d };
    } catch {
      // socket exists but the runtime isn't running
    }
  }
  return null;
}

async function ensureImage() {
  try {
    await docker.getImage(ENGINE_IMAGE).inspect();
    return;
  } catch {}
  const bundled = path.join(process.resourcesPath || '', 'engine-image.tar.gz');
  if (!fs.existsSync(bundled)) throw new Error('The PocketCloud engine is missing from this install. Reinstall PocketCloud.');
  send({ step: 'engine', detail: 'Installing the PocketCloud engine (first launch only)…' });
  const stream = await docker.loadImage(fs.createReadStream(bundled));
  await new Promise((resolve, reject) => docker.modem.followProgress(stream, (err) => (err ? reject(err) : resolve())));
}

async function ensureEngine() {
  const existing = (await docker.listContainers({ all: true, filters: { name: [`^/${ENGINE_NAME}$`] } }))[0];
  const imageId = (await docker.getImage(ENGINE_IMAGE).inspect()).Id;
  // Reuse a running engine only if it runs this app's engine; otherwise replace it (its data volume stays).
  if (existing?.State === 'running' && existing.ImageID === imageId) {
    const port = existing.Ports.find((p) => p.PrivatePort === 4566 && p.PublicPort)?.PublicPort;
    if (port) return `http://localhost:${port}`;
  }
  if (existing) {
    // Stop first so the engine saves its state; a forced remove alone would kill it mid-write.
    const old = docker.getContainer(existing.Id);
    await old.stop({ t: 20 }).catch(() => {});
    await old.remove({ force: true });
  }
  const port = await freePort(4566);
  send({ step: 'engine', detail: 'Starting the PocketCloud engine…' });
  const c = await docker.createContainer({
    name: ENGINE_NAME,
    Image: ENGINE_IMAGE,
    Labels: { 'cloudlab.app': 'engine' },
    // Keep VPCs, instances and load balancers across engine and app restarts.
    // Security groups and network ACLs filter traffic between instances, like on AWS.
    Env: ['CLOUDLAB_STORAGE_MODE=persistent', 'CLOUDLAB_NETWORK_SECURITY_GROUP_ENFORCEMENT_ENABLED=true'],
    ExposedPorts: { '4566/tcp': {} },
    HostConfig: {
      PortBindings: { '4566/tcp': [{ HostIp: '127.0.0.1', HostPort: String(port) }] },
      Binds: ['/var/run/docker.sock:/var/run/docker.sock', 'cloudlab-engine-data:/app/data'],
      RestartPolicy: { Name: 'unless-stopped' },
    },
  });
  await c.start();
  return `http://localhost:${port}`;
}

async function startConsole() {
  const port = await freePort(4600);
  Object.assign(process.env, {
    PORT: String(port),
    ENGINE_ENDPOINT: engineEndpoint,
    DOCKER_SOCK: runtime.socketPath,
    CLOUDLAB_STATE_DIR: path.join(app.getPath('userData'), 'state'),
  });
  await import(pathToFileURL(path.join(HERE, 'app', 'server', 'index.mjs')).href);
  const url = `http://localhost:${port}`;
  await waitFor(async () => (await get(`${url}/api/meta`))?.status === 200, 20000, 'The console');
  return url;
}

async function boot() {
  try {
    send({ step: 'runtime', detail: 'Checking your license…' });
    const lic = await license.check();
    trialDaysLeft = null;
    if (!lic.ok) {
      // Only a computer with no license gets the trial; a refunded or long-offline key still stops here.
      const trial = lic.reason === 'none' ? license.trial() : null;
      if (!trial?.ok) return send({ step: 'activate', reason: trial ? 'expired' : lic.reason });
      trialDaysLeft = trial.daysLeft;
    }

    send({ step: 'runtime', detail: 'Looking for a container runtime…' });
    const found = await findRuntime();
    if (!found) return send({ step: 'missing' });
    runtime = found;
    docker = found.docker;

    const settings = readSettings();
    if (settings.allowed !== runtime.socketPath) {
      send({ step: 'consent', runtime: runtime.name });
      const allowed = await new Promise((resolve) => ipcMain.once('consent', (_e, ok) => resolve(ok)));
      if (!allowed) return app.quit();
      writeSettings({ ...settings, allowed: runtime.socketPath });
    }

    send({ step: 'engine', detail: `Using ${runtime.name}. Preparing the engine…`, runtime: runtime.name });
    await ensureImage();
    engineEndpoint = await ensureEngine();
    send({ step: 'engine', detail: 'Waiting for the engine…', runtime: runtime.name });
    await waitFor(async () => (await get(`${engineEndpoint}/_cloudlab/init`))?.status === 200, 120000, 'The engine');

    send({ step: 'console', detail: 'Opening the console…', runtime: runtime.name });
    if (!consoleUrl) consoleUrl = await startConsole();
    win.loadURL(consoleUrl);
    buildMenu();
  } catch (e) {
    send({ step: 'error', detail: e.message });
  }
}

/* ---------------- cloud control ---------------- */

async function stopCloud() {
  if (!docker) return;
  const lists = await Promise.all([
    docker.listContainers({ filters: { label: ['io.cloudlab.service=ec2'] } }),
    docker.listContainers({ filters: { label: [`cloudlab.engine=${engineEndpoint}`] } }),
    docker.listContainers({ filters: { name: [`^/${ENGINE_NAME}$`] } }),
  ]);
  await Promise.all(lists.flat().map((c) => docker.getContainer(c.Id).stop({ t: 5 }).catch(() => {})));
}

function showStart(state) {
  win.webContents.once('did-finish-load', () => (state ? send(state) : boot()));
  win.loadFile(path.join(HERE, 'start', 'index.html'));
}

async function showLicense() {
  const lic = license.read();
  if (!lic) return showStart({ step: 'activate', reason: 'trial', daysLeft: license.trial().daysLeft });
  const masked = lic.key.length > 8 ? `${lic.key.slice(0, 4)}…${lic.key.slice(-4)}` : lic.key;
  const { response } = await dialog.showMessageBox(win, {
    type: 'info',
    message: 'PocketCloud is activated',
    detail: `Licensed to ${lic.name || lic.email || 'you'}${lic.email ? ` (${lic.email})` : ''}\nKey ${masked}\nActivated ${new Date(lic.activatedAt).toLocaleDateString()}\n\nOne key works on up to 3 computers. Deactivate this computer to move the license to another one.`,
    buttons: ['OK', MAC ? 'Deactivate This Mac' : 'Deactivate This PC'],
    defaultId: 0,
    cancelId: 0,
  });
  if (response === 1) {
    await license.deactivate();
    buildMenu();
    showStart();
  }
}

function buildMenu() {
  const licensed = !!license?.read();
  const licenseItem = {
    label: licensed || trialDaysLeft === null ? 'License…' : `Buy or Activate… (${trialDaysLeft} ${trialDaysLeft === 1 ? 'day' : 'days'} left)`,
    enabled: licensed || (trialDaysLeft !== null && !!consoleUrl),
    click: showLicense,
  };
  const template = [
    MAC ? {
      label: app.name,
      submenu: [
        { role: 'about' },
        licenseItem,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    } : { label: 'File', submenu: [licenseItem, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    {
      label: 'Cloud',
      submenu: [
        { label: 'Open Console in Browser', enabled: !!consoleUrl, click: () => shell.openExternal(consoleUrl) },
        { label: `Engine: ${engineEndpoint || 'not running'}`, enabled: false },
        { label: `Runtime: ${runtime?.name || 'none'}`, enabled: false },
        { type: 'separator' },
        { label: 'Restart Engine', enabled: !!docker, click: async () => { await docker.getContainer(ENGINE_NAME).restart().catch(() => {}); win.reload(); } },
        { label: 'Show Data Folder', click: () => shell.openPath(app.getPath('userData')) },
        { type: 'separator' },
        { label: 'Stop Cloud and Quit', enabled: !!docker, click: async () => { await stopCloud(); app.quit(); } },
      ],
    },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  if (!MAC) template.push({ role: 'help', submenu: [{ label: 'About PocketCloud', click: () => app.showAboutPanel() }] });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

/* ---------------- window ---------------- */

function createWindow() {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: 'PocketCloud',
    backgroundColor: '#070809',
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true },
  });
  // Links that leave the console (load balancer endpoints, docs) open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadFile(path.join(HERE, 'start', 'index.html'));
  win.webContents.once('did-finish-load', boot);
}

ipcMain.on('retry', () => boot());
ipcMain.handle('activate', async (_e, key) => {
  const r = await license.activate(key);
  if (r.ok) buildMenu();
  return r;
});
ipcMain.on('buy', () => shell.openExternal(CHECKOUT_URL));
ipcMain.on('open', (_e, url) => /^https:\/\//.test(url) && shell.openExternal(url));

app.setName('PocketCloud');
// Keep the data folder from when the app was called CloudLab, so existing installs keep their
// license activation, settings and lab state after the rename.
app.setPath('userData', path.join(app.getPath('appData'), 'CloudLab'));
app.whenReady().then(() => {
  license = new License(app.getPath('userData'));
  buildMenu();
  createWindow();
  app.on('activate', () => BrowserWindow.getAllWindows().length === 0 && createWindow());
  // A window left open past the end of the trial still reaches the paywall.
  setInterval(() => {
    if (trialDaysLeft === null || license.read() || license.trial().ok) return;
    if (win && !win.isDestroyed() && win.webContents.getURL().startsWith('http')) showStart();
  }, 3600 * 1000);
});
// The cloud keeps running after the window closes, so reopening is instant.
app.on('window-all-closed', () => app.quit());
