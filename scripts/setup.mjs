#!/usr/bin/env node
// First-time setup (and safe to run again): `npm run setup`, or double-click Start.command on a Mac.
//   1. checks Node and Claude Code
//   2. installs packages and builds the office page (only when needed)
//   3. creates office.json (asks the office name and your name) and picks a free port
//   4. copies your starting files from defaults/ (rules, the Demo Studio) and connects the Demo Studio
//   5. offers to run the office in the background (macOS), or starts it now with --start
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START = process.argv.includes('--start');
const c = { b: (s) => `\x1b[1m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, g: (s) => `\x1b[32m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m` };
const step = (s) => console.log(`\n${c.b('›')} ${s}`);
const ok = (s) => console.log(`  ${c.g('✓')} ${s}`);
const die = (s) => { console.error(`\n${c.r('✖')} ${s}\n`); process.exit(1); };

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const lines = rl[Symbol.asyncIterator]();
async function ask(q, def = '') {
  if (!process.stdin.isTTY && process.env.CI) return def;
  process.stdout.write(`  ${q}${def ? c.dim(` [${def}]`) : ''}: `);
  const { value, done } = await lines.next();
  if (done) { process.stdout.write('\n'); return def; }
  return value.trim() || def;
}
const run = (cmd, args, cwd = ROOT) => {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) die(`"${cmd} ${args.join(' ')}" failed. Scroll up for the reason.`);
};
const portFree = (port) => new Promise((res) => {
  const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true)));
  s.listen(port, '127.0.0.1');
});

console.log(`\n${c.b('🏢 My Office — setup')}`);

// 1. Node and Claude Code
step('Checking your computer');
const major = Number(process.versions.node.split('.')[0]);
if (major < 18) die(`Node ${process.versions.node} is too old. Install the LTS version from https://nodejs.org and run this again.`);
ok(`Node ${process.versions.node}`);
const claude = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['claude'], { encoding: 'utf8' });
if (claude.status === 0) ok('Claude Code found');
else console.log(`  ${c.y('!')} Claude Code is not installed. You can use free AI models instead (next questions), or\n    install it from https://claude.com/claude-code and run ${c.b('claude')} once to log in.`);

// 2. packages and the office page
step('Installing packages (first time takes a few minutes)');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
if (!fs.existsSync(path.join(ROOT, 'node_modules'))) run(npm, ['install', '--no-fund', '--no-audit']);
ok('Server packages');
const APP = path.join(ROOT, 'premium-app');
if (!fs.existsSync(path.join(APP, 'node_modules'))) run(npm, ['install', '--no-fund', '--no-audit'], APP);
ok('Office page packages');
const built = path.join(ROOT, 'web-premium', 'index.html');
const newest = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((t, e) => {
  const p = path.join(dir, e.name);
  return Math.max(t, e.isDirectory() ? newest(p) : fs.statSync(p).mtimeMs);
}, 0);
if (!fs.existsSync(built) || newest(path.join(APP, 'src')) > fs.statSync(built).mtimeMs) {
  step('Building the office page');
  run(npm, ['run', 'build'], APP);
}
ok('Office page ready');

// 3. office.json
const OFFICE = path.join(ROOT, 'office.json');
let office;
if (fs.existsSync(OFFICE)) {
  office = JSON.parse(fs.readFileSync(OFFICE, 'utf8'));
  ok(`Settings: office.json (${office.name ?? 'Office'})`);
} else {
  step('A few questions about your office (Enter keeps the suggestion)');
  office = JSON.parse(fs.readFileSync(path.join(ROOT, 'office.example.json'), 'utf8'));
  office.ownerName = await ask('Your name', office.ownerName);
  office.name = await ask('Office name', office.ownerName && office.ownerName !== 'You' ? `${office.ownerName}'s Office` : office.name);
  office.bossName = await ask('Name of the Boss (the agent who hands out tasks)', office.bossName);
}
// the office's default AI: every agent without its own model uses it
if (!fs.existsSync(OFFICE)) {
  const found = claude.status === 0;
  const pick = (await ask(`Which AI should your agents use? 1 = Claude${found ? ' (found on this computer)' : ''}, 2 = ChatGPT (your ChatGPT account, through OpenAI's Codex, about 370 MB), 3 = Gemini (your Google account, through Google's Antigravity CLI, about 110 MB)`, found ? '1' : '2')).trim();
  if (pick === '2' || pick === '3') {
    const name = pick === '2' ? 'ChatGPT' : 'Gemini';
    step(`Connecting ${name}`);
    const ai = pick === '2' ? (await import('../server/providers/codex.mjs')).codex : (await import('../server/providers/gemini.mjs')).gemini;
    const { url } = await ai.login();
    console.log(`  Sign in with your ${name === 'ChatGPT' ? 'ChatGPT' : 'Google'} account in the browser.${url ? ` If it did not open: ${url}` : ''}`);
    let signedIn = null;
    for (let i = 0; i < 300 && !signedIn; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      signedIn = await ai.account().catch(() => null);
    }
    if (!signedIn) { ai.stop(); die(`${name} sign-in did not finish. Run this again, or choose Claude.`); }
    const model = (await ai.models())[0];
    ai.stop(); // the office starts it again when it needs it
    if (!model) die(`${name} returned no models. Run this again, or choose Claude.`);
    office.model = model.id;
    ok(`Default AI: ${model.name} (${name}${signedIn.email ? `, ${signedIn.email}` : ''})`);
  } else ok('Default AI: Claude');
}
if (!office.port) {
  let port = 4800;
  while (!(await portFree(port)) && port < 4900) port++;
  office.port = port;
}
fs.writeFileSync(OFFICE, JSON.stringify(office, null, 2) + '\n');
ok(`Port ${office.port}`);
const URL_ = `http://127.0.0.1:${office.port}`;

// 4. your own files (never in git) and the example project
const { ensureUserFiles } = await import('../server/lib.mjs');
for (const f of ensureUserFiles()) ok(`${f} (your copy, from defaults/)`);
const links = (() => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, '.runtime', 'links.json'), 'utf8')); } catch { return {}; } })();
if (fs.existsSync(path.join(ROOT, 'projects', 'demo', 'project.json')) && !links.demo) {
  step('Connecting the Demo Studio example');
  run(process.execPath, [path.join(ROOT, 'scripts', 'connect.mjs'), 'demo', path.join(ROOT, 'workspace', 'demo-app'), '--room', 'Demo Studio']);
}
if (fs.existsSync(path.join(ROOT, 'projects', 'demo'))) ok('Demo Studio');

// 5. run it
console.log(`\n${c.g(c.b('Done!'))} Your office: ${c.b(URL_)}`);
console.log(`
  Next:
    ${c.b('npm run office')}       add your own projects and agents, edit rules and limits
    ${c.b('npm run connect -- <id> "/path/to/project" --room "Name"')}   connect a project folder
    Docs: README.md · docs/DESIGN.md (your own 3D design)`);

if (process.platform === 'darwin' && !START && process.stdin.isTTY) {
  const a = await ask('\nRun the office in the background, starting with your Mac? (y/n)', 'y');
  if (/^y/i.test(a)) { rl.close(); run(process.execPath, [path.join(ROOT, 'scripts', 'service.mjs'), 'install']); process.exit(0); }
}
rl.close();
if (START) {
  console.log(`\nStarting the office… (keep this window open; Ctrl+C stops it)\n`);
  const srv = spawn(process.execPath, [path.join(ROOT, 'server', 'server.mjs')], { cwd: ROOT, stdio: 'inherit' });
  setTimeout(() => spawnSync(process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'explorer' : 'xdg-open', [URL_]), 1500);
  srv.on('exit', (code) => process.exit(code ?? 0));
} else {
  console.log(`\nStart it any time with ${c.b('npm start')} and open ${URL_}\n`);
}
