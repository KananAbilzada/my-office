#!/usr/bin/env node
// `npm run office` — a simple menu for changing your office without touching code:
// add projects (rooms) and agents, edit an agent's rules and limits, rename people, change the design.
// Everything is written to the same files the office map edits (server/orgedit.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline';
import { stdin, stdout } from 'node:process';
import { ROOT, agentsDir } from '../server/lib.mjs';
import {
  addAgent, addProject, listDesigns, listProjectsWithPeople, listTemplates, parseAgent, readOffice,
  removeAgent, updateAgent, updateOffice, isLimitsTitle, slug,
} from '../server/orgedit.mjs';

const rl = readline.createInterface({ input: stdin, output: stdout, terminal: stdin.isTTY });
// lines are read in order from a queue, so typed and piped answers both work
const lines = rl[Symbol.asyncIterator]();
async function question(q) {
  stdout.write(q);
  const { value, done } = await lines.next();
  if (done) { stdout.write('\n'); rl.close(); process.exit(0); }
  if (!stdin.isTTY) stdout.write(`${value}\n`);
  return value;
}
const c = { b: (s) => `\x1b[1m${s}\x1b[0m`, dim: (s) => `\x1b[2m${s}\x1b[0m`, g: (s) => `\x1b[32m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m` };
const ask = async (q, def = '') => (await question(`${q}${def ? c.dim(` [${def}]`) : ''}: `)).trim() || def;
const yes = async (q, def = false) => /^(y|yes|h|hə|beli|bəli)$/i.test(await ask(`${q} (y/n)`, def ? 'y' : 'n'));
// a folder dragged into the terminal may come quoted or with escaped spaces
const folderPath = (s) => s.replace(/^['"]|['"]$/g, '').replace(/\\(.)/g, '$1').replace(/^~(?=$|\/)/, process.env.HOME ?? '~');

async function choose(title, items, label = (x) => x) {
  if (!items.length) { console.log(c.y('  (nothing to choose)')); return null; }
  console.log(`\n${c.b(title)}`);
  items.forEach((x, i) => console.log(`  ${c.b(String(i + 1).padStart(2))}  ${label(x)}`));
  const n = Number(await ask('Number (Enter = back)'));
  return n >= 1 && n <= items.length ? items[n - 1] : null;
}
async function pickAgent() {
  const projects = listProjectsWithPeople();
  const p = projects.length === 1 ? projects[0] : await choose('Which project?', projects, (x) => `${x.room} ${c.dim(`(${x.id})`)}`);
  if (!p) return null;
  const a = await choose(`Who in ${p.room}?`, p.people, (x) => `${x.name} — ${x.role}${x.teamLead ? ' ★' : ''} ${c.dim(`(${x.agent})`)}`);
  return a ? { project: p, person: a } : null;
}
function openInEditor(file) {
  const cmd = process.platform === 'darwin' ? ['open', ['-e', file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : ['xdg-open', [file]];
  const r = spawnSync(cmd[0], cmd[1], { stdio: 'ignore' });
  if (r.status !== 0) console.log(`  Open this file in any text editor: ${file}`);
}

// ---------- actions ----------
function showOffice() {
  const o = readOffice();
  console.log(`\n${c.b(o.name ?? 'Office')}  ${c.dim(`design: ${o.design ?? 'demo'}`)}`);
  console.log(`  👤 ${o.ownerName ?? 'You'} (owner)`);
  console.log(`  └─ 👔 ${o.bossName ?? 'The Boss'} (boss: sends every task to the right worker)`);
  for (const p of listProjectsWithPeople()) {
    console.log(`     └─ 🏢 ${c.b(p.room)} ${c.dim(`(${p.id})`)}`);
    for (const a of p.people) console.log(`        ${a.teamLead ? '★' : '•'} ${a.name} — ${a.role} ${c.dim(`${a.agent}${a.dir ? ` · ${a.dir}/` : ''}`)}`);
  }
  console.log(c.dim('\n  Tip: the 🕸 Map button in the office shows all of this, with rules and access.'));
}

async function newProject() {
  console.log(`\n${c.b('Add a project (a room in the office)')}`);
  const room = await ask('Room name (e.g. "Mobile App")');
  if (!room) return;
  const id = await ask('Short id (letters, digits, -)', slug(room));
  const folder = folderPath(await ask('Project folder on this computer (you can drag the folder here)'));
  const r = addProject({ id, room });
  console.log(c.g(`  ✓ Room "${room}" created: ${r.dir}`));
  if (folder) {
    const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'connect.mjs'), r.id, folder, '--room', room], { stdio: 'inherit' });
    if (res.status !== 0) console.log(c.y(`  Folder not connected. Later: npm run connect -- ${r.id} "/path/to/folder" --room "${room}"`));
  }
  if (await yes('Add the first agent now?', true)) await newAgent(r.id);
}

async function newAgent(projectId) {
  const projects = listProjectsWithPeople();
  const p = projectId ? projects.find((x) => x.id === projectId) : projects.length === 1 ? projects[0] : await choose('Add to which project?', projects, (x) => x.room);
  if (!p) return;
  console.log(`\n${c.b(`New agent in ${p.room}`)}`);
  const name = await ask('Name (shown in the office, e.g. "Ada")');
  if (!name) return;
  const role = await ask('Role (e.g. "iOS developer")', 'Developer');
  const tpl = await choose('Start from which template?', [...listTemplates(), 'custom'], (t) => ({
    generic: 'generic — any kind of work', frontend: 'frontend — web screens', backend: 'backend — API, database', ios: 'ios — iPhone app',
    android: 'android — Android app', marketing: 'marketing — ads, posts, videos', lead: 'lead ★ — splits work between the team',
    analyst: 'analyst — data, reports', copywriter: 'copywriter — texts, posts, newsletters', designer: 'designer — visuals, logos, slides',
    support: 'support — customer replies, FAQs', custom: '✎ custom — write your own instructions',
  })[t] ?? t) ?? 'generic';
  const instructions = tpl === 'custom' ? await ask('Instructions: what it does and how it works (one line, more can be added in its file later)') : undefined;
  if (tpl === 'custom' && !instructions) return console.log(c.y('  No instructions written: no agent was added.'));
  const dir = (await ask('Work folder inside the project (Enter = whole project)')).replace(/^\.?\/?/, '');
  const description = await ask('One sentence: what should be given to this agent? (Enter = from template)');
  const id = await ask('Short id', slug(role) || slug(name));
  const r = addAgent({ project: p.id, name, role, id, template: tpl, dir, description, instructions, teamLead: tpl === 'lead' });
  console.log(c.g(`  ✓ ${name} added. Rules file: ${r.file}`));
  console.log(c.dim('  The office updates by itself. Tell the Boss about the new worker by editing office/rehber.md (routing), or in the Map.'));
  if (await yes('Open the rules file now to edit?')) openInEditor(path.join(ROOT, r.file));
}

async function editLimits() {
  const sel = await pickAgent();
  if (!sel) return;
  const file = path.join(agentsDir(sel.project.id), `${sel.person.agent}.md`);
  const doc = parseAgent(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  const sec = doc.sections.find((s) => isLimitsTitle(s.title));
  let limits = (sec?.body ?? '').split('\n').filter((l) => /^\s*[-*]/.test(l)).map((l) => l.replace(/^\s*[-*]\s*/, ''));
  for (;;) {
    console.log(`\n${c.b(`Limits of ${sel.person.name}`)} ${c.dim('(things the agent must never do)')}`);
    limits.forEach((l, i) => console.log(`  ${c.b(String(i + 1).padStart(2))}  ${l}`));
    if (!limits.length) console.log(c.dim('  (none yet)'));
    const a = (await ask('\n[a] add  [d] delete  [s] save  [q] cancel', 's')).toLowerCase();
    if (a === 'a') { const t = await ask('New limit'); if (t) limits.push(t); }
    else if (a === 'd') { const n = Number(await ask('Number to delete')); if (n >= 1 && n <= limits.length) limits.splice(n - 1, 1); }
    else if (a === 's') { updateAgent(sel.project.id, sel.person.agent, { limits }); console.log(c.g('  ✓ Saved')); return; }
    else return;
  }
}

async function editRules() {
  const sel = await pickAgent();
  if (!sel) return;
  const file = path.join(agentsDir(sel.project.id), `${sel.person.agent}.md`);
  console.log(c.dim(`\n  The rules are plain text. Each "## Title" line starts a section. Save the file when done.\n  ${file}`));
  openInEditor(file);
}

async function editPerson() {
  const sel = await pickAgent();
  if (!sel) return;
  const file = path.join(agentsDir(sel.project.id), `${sel.person.agent}.md`);
  const doc = parseAgent(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
  const desc = doc.fm.find(([k]) => k === 'description')?.[1] ?? '';
  const name = await ask('Name', sel.person.name);
  const role = await ask('Role', sel.person.role);
  console.log(c.dim(`  Now: ${desc}`));
  const description = await ask('What should be given to this agent? (Enter = keep)', '');
  updateAgent(sel.project.id, sel.person.agent, { name, role, ...(description ? { description } : {}) });
  console.log(c.g('  ✓ Saved'));
}

async function deleteAgent() {
  const sel = await pickAgent();
  if (!sel) return;
  if (!(await yes(`Remove ${sel.person.name} from ${sel.project.room}? (the rules file is kept in agents/.removed)`))) return;
  removeAgent(sel.project.id, sel.person.agent);
  console.log(c.g('  ✓ Removed'));
}

async function names() {
  const o = readOffice();
  updateOffice({
    name: await ask('Office name', o.name ?? 'Office'),
    ownerName: await ask('Your name', o.ownerName ?? 'You'),
    bossName: await ask('Boss name (the agent who hands out tasks)', o.bossName ?? 'The Boss'),
  });
  console.log(c.g('  ✓ Saved. Reload the office page to see the names.'));
}

async function design() {
  const d = await choose('Which design?', listDesigns(), (x) => `${x}${(readOffice().design ?? 'demo') === x ? c.g('  ← now') : ''}`);
  if (!d) return;
  updateOffice({ design: d });
  console.log(c.g(`  ✓ Design: ${d}. Reload the office page.`), c.dim('\n  How to make your own: docs/DESIGN.md'));
}

const MENU = [
  ['Show my office', showOffice],
  ['Add a project (room)', newProject],
  ['Add an agent', () => newAgent()],
  ['Edit an agent\'s limits (what it must never do)', editLimits],
  ['Edit an agent\'s rules (opens the text file)', editRules],
  ['Rename an agent / change its role or description', editPerson],
  ['Remove an agent', deleteAgent],
  ['Office and boss names', names],
  ['Change the design', design],
];

console.log(`\n${c.b('🏢 My Office')} ${c.dim('— change your office without code. Ctrl+C to quit.')}`);
for (;;) {
  const item = await choose('What do you want to do?', MENU, ([label]) => label);
  if (!item) break;
  try { await item[1](); } catch (e) { console.log(c.r(`  ✖ ${e.message}`)); }
}
rl.close();
