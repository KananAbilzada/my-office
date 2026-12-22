// Which Claude Code engine the office runs on. The Agent SDK ships its own copy, but it only changes with "npm install",
// so new models (e.g. Opus 5.6) would be missing until then. The newest Claude Code on this computer is used instead:
//   the SDK's own copy · `claude` in the terminal · the copy the Claude desktop app keeps up to date (macOS)
// None of them is required: with nothing newer installed, the SDK's own copy is used.
// Chosen once, when the office starts: a newer Claude Code is picked up at the next restart.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

const VERSION = /(\d+)\.(\d+)\.(\d+)/;
export const parse = (s) => VERSION.exec(String(s ?? ''))?.slice(1, 4).map(Number) ?? null;
export const newer = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
const ls = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };

function bundledVersion() {
  try {
    const dir = path.dirname(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
    return parse(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).claudeCodeVersion);
  } catch { return null; }
}

const asked = new Map(); // real path + mtime → version (`claude --version` runs once per installed copy)
function versionOf(file) {
  try {
    const key = `${file}:${fs.statSync(file).mtimeMs}`;
    if (!asked.has(key)) {
      let v = null;
      try { v = parse(execFileSync(file, ['--version'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch { /* does not run: skipped */ }
      asked.set(key, v);
    }
    return asked.get(key);
  } catch { return null; }
}

function installed() {
  const files = new Set();
  for (const dir of [...(process.env.PATH ?? '').split(path.delimiter), path.join(os.homedir(), '.local', 'bin')]) {
    if (!dir) continue;
    try { files.add(fs.realpathSync(path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude'))); } catch { /* not here */ }
  }
  if (process.platform === 'darwin') {
    const app = path.join(os.homedir(), 'Library', 'Application Support', 'Claude', 'claude-code');
    for (const v of ls(app).filter((n) => parse(n))) {
      for (const build of ls(path.join(app, v))) {
        const dir = path.join(app, v, build);
        const file = path.join(dir, 'claude.app', 'Contents', 'MacOS', 'claude');
        if (fs.existsSync(path.join(dir, '.verified')) && fs.existsSync(file)) files.add(file); // .verified: the download is complete
      }
    }
  }
  return [...files];
}

const bad = new Set(); // copies that failed to answer: not used again until the server restarts
let found = null;

/** { path, version }: path is null for the SDK's own copy */
export function claudeEngine() {
  if (found && (!found.path || fs.existsSync(found.path))) return found; // looked for again only if that copy was deleted
  const own = bundledVersion();
  let best = { path: null, version: own };
  for (const file of own ? installed() : []) {
    if (bad.has(file)) continue;
    const v = versionOf(file);
    // another major version may talk to the SDK differently: left alone
    if (v && v[0] === own[0] && newer(v, best.version)) best = { path: file, version: v };
  }
  found = { path: best.path, version: best.version?.join('.') ?? '' };
  return found;
}

export function rejectEngine(file) { if (file) { bad.add(file); found = null; } }

/** options for query() */
export const engineOptions = () => { const { path: p } = claudeEngine(); return p ? { pathToClaudeCodeExecutable: p } : {}; };
