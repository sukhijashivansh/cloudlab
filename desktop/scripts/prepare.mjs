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
// The engine image ships inside the app, tagged with the app version, so first launch works offline
// and an app update replaces the engine.
const { version } = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
const image = `cloudlab/engine:${version}`;
const bundle = path.join(desktop, 'resources', 'engine-image.tar.gz');
const stamp = path.join(desktop, 'resources', 'engine-version.txt');
if (!fs.existsSync(bundle) || !fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== version || process.env.REBUILD_ENGINE) {
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  execSync(`docker build -t ${image} -f docker/Dockerfile .`, { cwd: path.join(root, 'engine'), stdio: 'inherit' });
  execSync(`docker save ${image} | gzip -6 > "${bundle}"`, { stdio: 'inherit', shell: '/bin/sh' });
  fs.writeFileSync(stamp, version);
}
console.log('staged app/ (server + console UI) and the engine image');
