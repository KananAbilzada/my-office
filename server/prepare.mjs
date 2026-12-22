// Installs packages and builds the office page when they are older than the files they come from.
// Runs before every start (server.mjs), so after a `git pull` nothing has to be done by hand. Nothing changed: ~20 ms.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'premium-app');
const PAGE = path.join(ROOT, 'web-premium', 'index.html');
const time = (f) => { try { return fs.statSync(f).mtimeMs; } catch { return 0; } };
// newest change in a file or folder (a folder's own time also changes when a file in it is deleted)
const newest = (f) => {
  let list;
  try { list = fs.readdirSync(f, { withFileTypes: true }); } catch { return time(f); }
  return list.reduce((t, e) => (e.name === '.DS_Store' ? t : Math.max(t, e.isDirectory() ? newest(path.join(f, e.name)) : time(path.join(f, e.name)))), 0);
};
const npm = (args, cwd) => spawnSync('npm', args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' }).status === 0;

// `npm install` may rewrite package-lock.json without changing any version, and git then refuses the next `git pull`.
// Such a file goes back to the committed one. Real changes stay: another version, or an edited package.json.
export function restoreLocks() {
  const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 });
  if (!fs.existsSync(path.join(ROOT, '.git'))) return;
  const changed = git('status', '--porcelain', '--untracked-files=no', '--', ':(glob)**/package.json', ':(glob)**/package-lock.json').stdout?.split('\n').map((l) => l.slice(3)) ?? [];
  for (const dir of ['', 'premium-app/']) {
    const lock = `${dir}package-lock.json`;
    if (!changed.includes(lock) || changed.includes(`${dir}package.json`)) continue;
    try {
      const ours = JSON.parse(git('show', `HEAD:${lock}`).stdout).packages, here = JSON.parse(fs.readFileSync(path.join(ROOT, lock), 'utf8')).packages;
      if (Object.entries(ours).every(([k, v]) => here[k] && here[k].version === v.version)) git('checkout', 'HEAD', '--', lock);
    } catch {}
  }
}

/** → true if everything is ready, false if an install or build failed (the older version stays usable). */
export function prepare() {
  restoreLocks();
  let ok = true;
  for (const [dir, name] of [[ROOT, 'server'], [APP, 'office page']]) {
    const done = path.join(dir, 'node_modules', '.package-lock.json'); // npm writes it at the end of an install
    if (time(done) >= Math.max(time(path.join(dir, 'package-lock.json')), time(path.join(dir, 'package.json')))) continue;
    console.log(`▸ Installing packages (${name})…`);
    // --no-save: package-lock.json stays as it is in git, so the next `git pull` is not blocked
    if (npm(['install', '--no-save', '--include=dev', '--no-fund', '--no-audit'], dir)) try { fs.utimesSync(done, new Date(), new Date()); } catch {}
    else { ok = false; console.error(`⚠ Packages were not installed (${name}). Is there internet? The office tries again at the next start.`); }
  }
  const sources = ['premium-app/src', 'premium-app/index.html', 'premium-app/package.json', 'premium-app/vite.config.ts', 'premium-app/tsconfig.json', 'web', 'designs/demo/prop-sizes.json'];
  if (Math.max(...sources.map((s) => newest(path.join(ROOT, s)))) > time(PAGE)) {
    console.log('▸ Building the office page…');
    if (!npm(['run', 'build'], APP)) { ok = false; console.error('⚠ The page was not built: the office opens with the previous one.'); }
  }
  return ok;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(prepare() ? 0 : 1);
