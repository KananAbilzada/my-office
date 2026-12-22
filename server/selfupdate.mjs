// After a `git pull` the office restarts by itself, so the new version is used without any command.
// It waits until no chat is working. Only in a git clone; only when engine files changed (a README change does nothing).
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ROOT } from './lib.mjs';

const GIT = path.join(ROOT, '.git');
const ENGINE = /^(server|web|premium-app|designs\/demo)\/|^package(-lock)?\.json$/;
const read = (f) => { try { return fs.readFileSync(path.join(GIT, f), 'utf8').trim(); } catch { return ''; } };
// the current commit, read from the files (no git process every few seconds)
function head() {
  const h = read('HEAD');
  if (!h.startsWith('ref: ')) return h;
  const ref = h.slice(5);
  return read(ref) || (read('packed-refs').split('\n').find((l) => l.endsWith(` ${ref}`)) ?? '').split(' ')[0];
}

export function watchForUpdates({ busy, restart }) {
  let running = head(), last = running, told = false;
  if (!running) return;
  setInterval(() => {
    const now = head();
    const settled = now === last && !fs.existsSync(path.join(GIT, 'index.lock')); // the pull has finished
    last = now;
    if (!now || now === running || !settled) return;
    let files;
    try { files = execFileSync('git', ['diff', '--name-only', running, now], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\n'); } catch { files = ['server/']; }
    if (!files.some((f) => ENGINE.test(f))) { running = now; return; }
    if (!told) console.log(`↻ New version (${now.slice(0, 7)}): the office restarts ${busy() ? 'when the chats that are working now finish' : 'now'}`);
    told = true;
    if (!busy()) restart();
  }, 3000).unref();
}
