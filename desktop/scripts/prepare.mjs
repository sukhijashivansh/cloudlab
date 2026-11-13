// Stages what the desktop app ships: the console server and the built console UI.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.resolve(desktop, '..');
const app = path.join(desktop, 'app');

execSync('npx vite build', { cwd: root, stdio: 'inherit' });
fs.rmSync(app, { recursive: true, force: true });
fs.mkdirSync(app, { recursive: true });
fs.cpSync(path.join(root, 'server'), path.join(app, 'server'), { recursive: true, filter: (p) => !p.includes(`${path.sep}init${path.sep}`) && !p.endsWith(`${path.sep}init`) });
fs.cpSync(path.join(root, 'dist'), path.join(app, 'dist'), { recursive: true });
// The engine image ships inside the app, so first launch works offline.
const bundle = path.join(desktop, 'resources', 'engine-image.tar.gz');
if (!fs.existsSync(bundle)) {
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  execSync('docker build -t cloudlab/engine:2.4.0 -f docker/Dockerfile .', { cwd: path.join(root, 'engine'), stdio: 'inherit' });
  execSync(`docker save cloudlab/engine:2.4.0 | gzip -6 > "${bundle}"`, { stdio: 'inherit', shell: '/bin/sh' });
}
console.log('staged app/ (server + console UI) and the engine image');
