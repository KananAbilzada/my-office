// After a `git pull` the office restarts by itself, so the new version is used without any command.
// It waits until no chat is working. Only in a git clone; only when engine files changed (a README change does nothing).
// The Update button on the page does that `git pull` (installUpdate). It looks for a new version when a page opens or
// the office starts, never on a timer.
import fs from 'node:fs';
import path from 'node:path';
import { execFile, execFileSync } from 'node:child_process';
import { ROOT } from './lib.mjs';
import { restoreLocks } from './prepare.mjs';
import { VERSION } from './version.mjs';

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

// never waits for a password or a key: without access there is simply no update
const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', LC_ALL: 'C' };
const git = (...args) => new Promise((resolve, reject) => execFile('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 120_000, maxBuffer: 1e8, env: ENV },
  (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).trim())) : resolve(out.trimEnd()))));
const isClone = () => fs.existsSync(GIT);

let checking = null, pulled = false;
/** Is there a newer version on GitHub? → { clone, number, next, version, offline, available, pending, news }.
 *  number: the version in use (1.2.0). next: the number on GitHub, null if it is the same. version: the date of the version in use. offline: GitHub did not answer, so "up to date" is not certain.
 *  pending: pulled, the restart is still to come. */
export function checkUpdate() {
  return (checking ??= (async () => {
    const none = { clone: isClone(), number: VERSION, next: null, version: null, offline: false, available: false, pending: pulled, news: [] };
    if (!none.clone || pulled) return none;
    try {
      none.version = await git('log', '-1', '--format=%cs');
      // a branch without an upstream has nothing to update from
      if (!(await git('rev-parse', '@{u}').catch(() => ''))) return { ...none, clone: false };
      await git('fetch', '--quiet').catch(() => { none.offline = true; }); // what the last look found still counts
      if (!(await git('diff', '--name-only', 'HEAD...@{u}')).split('\n').some((f) => ENGINE.test(f))) return none;
      const news = (await git('log', '--no-merges', '--format=%s', '-n', '8', 'HEAD..@{u}')).split('\n').filter(Boolean);
      const there = /VERSION = '([\d.]+)'/.exec(await git('show', '@{u}:server/version.mjs').catch(() => ''))?.[1];
      return { ...none, available: true, news, next: there && there !== VERSION ? there : null };
    } catch { return { ...none, offline: true }; }
  })().finally(() => { checking = null; }));
}

let installing = null;
/** The Update button: the same as `git pull`. The watcher below then restarts the office. */
export function installUpdate() {
  return (installing ??= (async () => {
    if (!isClone()) throw new Error('This office was not cloned with git, so it cannot update itself.');
    await checking; // two git commands at once would block each other
    restoreLocks(); // a package-lock.json that only npm touched
    try { await git('pull', '--ff-only', '--quiet'); } catch (e) {
      const files = (/overwritten by merge:\n((?:\t.*\n?)+)/.exec(e.message)?.[1] ?? '').split('\n').map((f) => f.trim()).filter(Boolean);
      if (files.length) throw new Error(`Not updated: these office files were changed on this computer: ${files.join(', ')}`);
      if (/not possible to fast-forward|diverging/i.test(e.message)) throw new Error('Not updated: this copy of the office has its own commits. Merge them with git.');
      if (/could not resolve host|unable to access|could not read from remote|timed out/i.test(e.message)) throw new Error('GitHub could not be reached. Check the internet and try again.');
      throw new Error(`Not updated: ${e.message.split('\n').filter(Boolean).pop() ?? 'git failed'}`);
    }
  })().finally(() => { installing = null; }));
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
    pulled = true;
    if (!told) console.log(`↻ New version (${now.slice(0, 7)}): the office restarts ${busy() ? 'when the chats that are working now finish' : 'now'}`);
    told = true;
    if (!busy()) restart();
  }, 3000).unref();
}
