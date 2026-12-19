// Connects a project to the office. Agents and the office plan live in My Office/projects/<name>/.
//
//   npm run connect -- <name> /path/project --room "Studio"   connects (same command on a new computer)
//   npm run connect -- <name> --room "New name"                renames the room
//   npm run connect -- <name> --off                            disconnects (files in My Office stay)
//
// Only two things are created in the project folder, and --off removes both:
//   .claude/agents               → shortcut to the My Office/projects/<name>/agents folder
//   .claude/settings.local.json  → hook entries (this file is personal and stays out of git)
// Even if My Office is deleted, the hooks silently do nothing and never get in Claude's way.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, agentsDir, projectFile, projectDir, readLinks, writeLinks, PORT } from '../server/lib.mjs';

const args = process.argv.slice(2);
const off = args.includes('--off');
const importAgents = args.includes('--import');
const roomIdx = args.indexOf('--room');
const room = roomIdx >= 0 ? args[roomIdx + 1] : undefined;
if (roomIdx >= 0) args.splice(roomIdx, 2);
const [name, target] = args.filter((a) => !a.startsWith('--'));

const fail = (msg) => { console.error(`✖ ${msg}`); process.exit(1); };
if (!name || !/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
  fail('Usage: npm run connect -- <name> /path/project   (name: letters, digits, - and _)');
}
if (name === 'office') fail('The name "office" is reserved for the Boss\'s chat. Pick another name.');

const links = readLinks();
const PROJECT = path.resolve(target ?? links[name] ?? '');
if (!target && !links[name]) fail(`No project folder given for "${name}".`);
if (!fs.existsSync(PROJECT) || !fs.statSync(PROJECT).isDirectory()) fail(`Folder not found: ${PROJECT}`);

const CLAUDE_DIR = path.join(PROJECT, '.claude');
const SETTINGS = path.join(CLAUDE_DIR, 'settings.local.json');
const LINK = path.join(CLAUDE_DIR, 'agents');
const OUR_AGENTS = agentsDir(name);
const HOOK = path.join(ROOT, 'server', 'hook.mjs');
// "|| true": if My Office is deleted or moved, the hook does nothing and raises no error
const COMMAND = `node "${HOOK}" 2>/dev/null || true`;
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop'];
const isOurs = (h) => typeof h?.command === 'string' && h.command.includes('server/hook.mjs') && h.command.includes(ROOT);

// ---------- hooks ----------
// file: .claude/settings.local.json; removes our hooks and (if enable) adds them again
function hookSettings(file, enable) {
  let s;
  try {
    s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  } catch (e) {
    fail(`Could not read ${file} (JSON error): ${e.message}`);
  }
  s.hooks ??= {};
  for (const ev of Object.keys(s.hooks)) {
    s.hooks[ev] = s.hooks[ev]
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length);
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  if (enable) for (const ev of EVENTS) (s.hooks[ev] ??= []).push({ hooks: [{ type: 'command', command: COMMAND, timeout: 3 }] });
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}
const settings = hookSettings(SETTINGS, !off);

// A worker's own folder ("dir", e.g. "Frontend"): when Claude opens in that folder
// it does not read the parent folder's .claude settings, so the hooks are written there too.
const PJ = projectFile(name);
const readProject = () => (fs.existsSync(PJ) ? JSON.parse(fs.readFileSync(PJ, 'utf8')) : null);
function workerDirs(proj) {
  const out = [];
  for (const p of proj?.people ?? []) {
    if (typeof p.dir !== 'string' || !p.dir) continue;
    const d = path.resolve(PROJECT, p.dir);
    const rel = path.relative(PROJECT, d);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { console.log(`  ⚠ ${p.agent}: "dir" must be inside the project folder, skipped`); continue; }
    if (!fs.existsSync(d)) { console.log(`  ⚠ ${p.agent}: folder not found (${d}), skipped`); continue; }
    out.push(d);
  }
  return out;
}
function syncWorkerHooks(proj, enable) {
  for (const d of workerDirs(proj)) {
    const file = path.join(d, '.claude', 'settings.local.json');
    if (!enable && !fs.existsSync(file)) continue;
    const s = hookSettings(file, enable);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
    console.log(`  ✓ hooks ${enable ? 'written' : 'removed'}: ${file}`);
  }
}

// ---------- disconnect ----------
if (off) {
  if (fs.existsSync(SETTINGS)) fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  syncWorkerHooks(readProject(), false);
  const st = fs.lstatSync(LINK, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() && path.resolve(CLAUDE_DIR, fs.readlinkSync(LINK)) === OUR_AGENTS) fs.unlinkSync(LINK);
  delete links[name];
  writeLinks(links);
  console.log(`✓ "${name}" disconnected: hooks and the agents shortcut were removed.`);
  console.log(`  The agents and the office plan stay in: ${projectDir(name)}`);
  process.exit(0);
}

// ---------- connect ----------
fs.mkdirSync(OUR_AGENTS, { recursive: true });
fs.mkdirSync(CLAUDE_DIR, { recursive: true });

// if the project already has agents: --import moves them into My Office, otherwise we stop
const existing = fs.lstatSync(LINK, { throwIfNoEntry: false });
const pointsToUs = existing?.isSymbolicLink() && path.resolve(CLAUDE_DIR, fs.readlinkSync(LINK)) === OUR_AGENTS;
if (existing && !pointsToUs) {
  let src = null;
  try { src = fs.realpathSync(LINK); } catch {} // broken shortcut
  const files = src ? fs.readdirSync(src).filter((f) => f.endsWith('.md')) : [];
  if (files.length && !importAgents) {
    fail(`${LINK} already has ${files.length} agent(s). Add --import at the end to move them into My Office.`);
  }
  for (const f of files) {
    const dest = path.join(OUR_AGENTS, f);
    if (fs.existsSync(dest)) console.log(`  ⚠ ${f} is already in My Office, the old one was not kept (project copy: ${path.join(src, f)})`);
    else fs.copyFileSync(path.join(src, f), dest);
  }
  if (existing.isSymbolicLink()) fs.unlinkSync(LINK);
  else fs.renameSync(LINK, `${LINK}.backup-${Date.now()}`); // we never delete a real folder; we keep it as a backup
  if (files.length) console.log(`✓ Moved ${files.length} agent(s) into My Office`);
}
if (!pointsToUs) fs.symlinkSync(OUR_AGENTS, LINK, 'dir');

fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
links[name] = PROJECT;
writeLinks(links);

// the project's room (project.json): room name and workers
const agents = readAgents(OUR_AGENTS);
let project = readProject();
if (!project) {
  // take the workers from the old format (.claude/office.json in the project)
  const legacy = path.join(CLAUDE_DIR, 'office.json');
  const old = fs.existsSync(legacy) ? JSON.parse(fs.readFileSync(legacy, 'utf8')) : null;
  project = { room: room ?? old?.name ?? name, people: old?.people ?? defaultPeople(agents) };
  if (old) { fs.unlinkSync(legacy); console.log('✓ Took the workers from the project\'s old office.json'); }
}
if (room) project.room = room;
// newly added agents get a worker automatically
const have = new Set(project.people.map((p) => p.agent));
for (const p of defaultPeople(agents)) if (!have.has(p.agent)) project.people.push(p);
fs.writeFileSync(PJ, JSON.stringify(project, null, 2) + '\n');
syncWorkerHooks(project, true);

console.log(`✓ "${name}" connected → ${PROJECT}
  Room:      ${project.room}
  Agents:    ${agents.join(', ') || '(none yet)'}
  Files:     ${projectDir(name)}

Next steps:
  1. Open the office (if it is already open, the room appears by itself):   npm start
  2. Open Claude Code in that project AGAIN (hooks and agents are read when a session starts).
  3. Browser: http://127.0.0.1:${PORT}
`);

// ---------- helpers ----------
function readAgents(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(); } catch { return []; }
  return files.map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = text.match(/^---\s*\n([\s\S]*?)\n---/);
    const n = m?.[1].match(/^name:\s*["']?([^"'\n]+?)["']?\s*$/m)?.[1];
    return n || f.replace(/\.md$/, '');
  });
}

// default workers for the agents (you can change their names and looks in project.json)
function defaultPeople(agents) {
  const NAMES = ['Mia', 'Sam', 'Nora', 'Eli', 'Zoe', 'Theo', 'Lena', 'Omar', 'Iris', 'Kai'];
  const SHIRTS = ['#3b82c4', '#b05cc2', '#e8684a', '#2f9e64', '#d4a017', '#0ea5e9', '#ec4899', '#7c4dff'];
  const SKINS = ['#f6cfae', '#d6a07a', '#ecbd96', '#a56d4a', '#c8956b'];
  const HAIRS = ['#1d1a1a', '#3a2a20', '#6b4a32', '#8e4a2c', '#d8b46a'];
  return [
    { agent: 'main', name: 'Boss', role: 'Main agent (Claude)', shirt: '#2b2f3a', skin: '#ecbd96', hair: '#3a2a20', pants: '#22252c' },
    ...agents.map((a, i) => ({
      agent: a, name: NAMES[i % NAMES.length], role: a,
      shirt: SHIRTS[i % SHIRTS.length], skin: SKINS[i % SKINS.length], hair: HAIRS[i % HAIRS.length],
    })),
  ];
}
