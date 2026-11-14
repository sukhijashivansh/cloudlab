// Stages what the desktop app ships: the console server, the built console UI and the engine image
// for each architecture the installers target (arm64 for Apple silicon, amd64 for Windows PCs).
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
const arches = (process.env.ENGINE_ARCHES || 'arm64,amd64').split(',');
for (const arch of arches) {
  const bundle = path.join(desktop, 'resources', `engine-image-${arch}.tar.gz`);
  const stamp = path.join(desktop, 'resources', `engine-version-${arch}.txt`);
  if (fs.existsSync(bundle) && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === version && !process.env.REBUILD_ENGINE) continue;
  fs.mkdirSync(path.dirname(bundle), { recursive: true });
  const tag = `${image}-${arch}`;
  execSync(`docker buildx build --platform linux/${arch} --load -t ${tag} -f docker/Dockerfile .`, { cwd: path.join(root, 'engine'), stdio: 'inherit' });
  // Saved under the plain version tag, which is what the app looks for.
  execSync(`docker tag ${tag} ${image} && docker save ${image} | gzip -6 > "${bundle}"`, { stdio: 'inherit', shell: '/bin/sh' });
  fs.writeFileSync(stamp, version);
}
// Leave the plain tag on this machine's own architecture, so a local install doesn't pick up the
// other build and run it emulated.
const native = process.arch === 'arm64' ? 'arm64' : 'amd64';
try { execSync(`docker tag ${image}-${native} ${image}`, { stdio: 'ignore' }); } catch {}
console.log(`staged app/ (server + console UI) and the engine image for ${arches.join(', ')}`);
