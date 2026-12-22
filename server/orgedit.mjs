// Changing the office: add/remove projects and agents, write an agent's description, rules and limits.
// Both the `npm run office` menu (scripts/office.mjs) and the office Map (/api/org/...) use this,
// so a change lands in the same files the same way from either path:
//   projects/<project>/project.json      room name, workers (name, role, color, folder)
//   projects/<project>/agents/<agent>.md the agent's description (frontmatter) and rules (## sections)
//   office.json                          office name, the Boss's and helper's names, design, rooms
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, MODEL_RE, PROJECTS, agentsDir, listProjects, projectFile, projectDir, readLinks } from './lib.mjs';

export const OFFICE_FILE = path.join(ROOT, 'office.json');
export const TEMPLATES = path.join(ROOT, 'templates', 'agents');
const ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const RESERVED = new Set(['office', 'main', 'menecer']);
const SHIRTS = ['#e8684a', '#3b82c4', '#b05cc2', '#2f9e64', '#d4a017', '#c2566b', '#4aa3a2', '#7c6cf0', '#e08a3c'];
const SKINS = ['#ecbd96', '#f6cfae', '#d6a07a', '#a56d4a', '#c8956b'];
const HAIRS = ['#3a2a20', '#6b4a32', '#1d1a1a', '#8e4a2c', '#d8b46a'];
const MODELS = ['Developer_Male_01', 'Developer_Female_01', 'Developer_Male_02', 'Developer_Female_02', 'Business_Male_02', 'Business_Female_02'];

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const fail = (msg) => { throw new Error(msg); };
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const writeJson = (f, data) => fs.writeFileSync(f, JSON.stringify(data, null, 2) + '\n');
const pick = (list, i) => list[i % list.length];
const clean = (s, max = 400) => String(s ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const oneLine = (s, max = 400) => clean(s, max).replace(/\s*\n\s*/g, ' ');

export function slug(text) {
  return String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/ə/g, 'e').replace(/ı/g, 'i').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}
const checkId = (id, what) => {
  if (!ID.test(id ?? '')) fail(`${what}: only lowercase letters, digits, - and _ (got "${id}")`);
  if (RESERVED.has(id)) fail(`${what}: "${id}" is reserved, pick another`);
  return id;
};

// ---------- office.json ----------
export function readOffice() {
  try { return readJson(OFFICE_FILE); } catch { return {}; }
}
export function updateOffice(patch) {
  const o = readOffice();
  for (const k of ['name', 'ownerName', 'bossName', 'design', 'timezone']) {
    if (patch[k] === undefined) continue;
    const v = oneLine(patch[k], 60);
    if (!v) delete o[k]; else o[k] = v;
  }
  if (patch.model !== undefined && MODEL_RE.test(patch.model)) o.model = patch.model;
  // model of the office's own agents (Boss...): { main: "gemini/..." }; "inherit" → the office default
  if (patch.agentModels && typeof patch.agentModels === 'object') {
    const m = { ...(o.agentModels ?? {}) };
    for (const [agent, v] of Object.entries(patch.agentModels)) {
      if (!/^[\w-]{1,40}$/.test(agent)) continue;
      if (typeof v === 'string' && v !== 'inherit' && MODEL_RE.test(v)) m[agent] = v;
      else delete m[agent];
    }
    if (Object.keys(m).length) o.agentModels = m; else delete o.agentModels;
  }
  // effort of the office's own agents: { main: "max" }; "inherit" → the office default. agentLimitFallbackEfforts: with their backup AI
  for (const key of ['agentEfforts', 'agentLimitFallbackEfforts']) {
    if (!patch[key] || typeof patch[key] !== 'object') continue;
    const m = { ...(o[key] ?? {}) };
    for (const [agent, v] of Object.entries(patch[key])) {
      if (!/^[\w-]{1,40}$/.test(agent)) continue;
      if (EFFORTS.includes(v)) m[agent] = v; else delete m[agent];
    }
    if (Object.keys(m).length) o[key] = m; else delete o[key];
  }
  // an AI's plan limit: wait and continue by itself (default on)
  if (typeof patch.limitResume === 'boolean') { if (patch.limitResume) delete o.limitResume; else o.limitResume = false; }
  // the backup AI of the office's own agents at their AI's plan limit: { main: "gemini/..." }; "inherit" → none (off)
  if (patch.agentLimitFallbacks && typeof patch.agentLimitFallbacks === 'object') {
    const m = { ...(o.agentLimitFallbacks ?? {}) };
    for (const [agent, v] of Object.entries(patch.agentLimitFallbacks)) {
      if (!/^[\w-]{1,40}$/.test(agent)) continue;
      if (typeof v === 'string' && v !== 'inherit' && MODEL_RE.test(v)) m[agent] = v;
      else delete m[agent];
    }
    if (Object.keys(m).length) o.agentLimitFallbacks = m; else delete o.agentLimitFallbacks;
  }
  if (o.design && !/^[\w-]{1,40}$/.test(o.design)) fail('design: letters, digits, - and _ only');
  writeJson(OFFICE_FILE, o);
  return o;
}
export function listDesigns() {
  try { return fs.readdirSync(path.join(ROOT, 'designs')).filter((d) => fs.statSync(path.join(ROOT, 'designs', d)).isDirectory()); } catch { return []; }
}

// ---------- agent .md ----------
/** text → { fm: [[key, value]...], sections: [{ title, body }] } — "title: null" is the intro before the first heading */
export function parseAgent(text) {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  const fm = [];
  if (m) for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) fm.push([kv[1], kv[2]]);
  }
  const body = m ? text.slice(m[0].length) : text;
  const sections = [];
  let cur = { title: null, lines: [] };
  for (const line of body.split('\n')) {
    const h = line.match(/^##\s+(.+)$/);
    if (h) { sections.push(cur); cur = { title: h[1].trim(), lines: [] }; continue; }
    cur.lines.push(line);
  }
  sections.push(cur);
  return { fm, sections: sections.map((s) => ({ title: s.title, body: s.lines.join('\n').trim() })).filter((s) => s.title || s.body) };
}
export function formatAgent({ fm, sections }) {
  const head = fm.map(([k, v]) => `${k}: ${v}`).join('\n');
  const parts = sections.map((s) => (s.title ? `## ${s.title}\n${s.body}`.trim() : s.body.trim())).filter(Boolean);
  return `---\n${head}\n---\n\n${parts.join('\n\n')}\n`;
}
const fmGet = (fm, k) => fm.find(([key]) => key === k)?.[1];
const fmSet = (fm, k, v) => { const e = fm.find(([key]) => key === k); if (e) e[1] = v; else fm.push([k, v]); };
// bullets of the limits section (bold text etc. stays as is — it is written back from the editor)
const bullets = (body) => body.split('\n').filter((l) => /^\s*(?:[-*]|\d+[.)])\s/.test(l)).map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').trim()).filter(Boolean);
export const limitLines = (doc) => bullets(doc.sections.find((s) => isLimitsTitle(s.title))?.body ?? '');
export const isLimitsTitle = (t) => /sərhəd|qadağ|limit|boundar|forbid|never/i.test(t ?? '');

const agentFile = (project, agent) => path.join(agentsDir(project), `${agent}.md`);
function readProject(project) {
  checkId(project, 'Project');
  if (!fs.existsSync(projectFile(project))) fail(`No such project: ${project}`);
  return readJson(projectFile(project));
}

/**
 * Changes an agent's description, name/role, rules and limits.
 * patch: { name?, role?, description?, limits?: string[], sections?: [{ title, body }] }
 * If sections is given, it replaces every section except the limits section; limits — the bullets of the limits section.
 */
export function updateAgent(project, agent, patch) {
  checkId(agent, 'Agent');
  const pj = readProject(project);
  const person = (pj.people ?? []).find((p) => p.agent === agent);
  if (!person) fail(`No agent "${agent}" in ${project}`);
  const file = agentFile(project, agent);
  const doc = parseAgent(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : `---\nname: ${agent}\n---\n`);

  if (patch.name !== undefined) person.name = oneLine(patch.name, 40) || person.name;
  if (patch.role !== undefined) person.role = oneLine(patch.role, 60) || person.role;
  if (patch.description !== undefined) fmSet(doc.fm, 'description', oneLine(patch.description, 2000));
  if (patch.model !== undefined) fmSet(doc.fm, 'model', MODEL_RE.test(patch.model) ? patch.model : 'inherit');
  if (patch.effort !== undefined) fmSet(doc.fm, 'effort', EFFORTS.includes(patch.effort) ? patch.effort : 'inherit');
  // the backup AI at the plan limit (office.mjs → agentLimitFallback): not set (off) unless picked
  if (patch.limitFallback !== undefined) {
    if (typeof patch.limitFallback === 'string' && patch.limitFallback !== 'inherit' && MODEL_RE.test(patch.limitFallback)) fmSet(doc.fm, 'limitFallback', patch.limitFallback);
    else doc.fm = doc.fm.filter(([k]) => k !== 'limitFallback');
  }
  if (patch.limitFallbackEffort !== undefined) {
    if (EFFORTS.includes(patch.limitFallbackEffort)) fmSet(doc.fm, 'limitFallbackEffort', patch.limitFallbackEffort);
    else doc.fm = doc.fm.filter(([k]) => k !== 'limitFallbackEffort');
  }

  if (Array.isArray(patch.sections)) {
    const misplaced = patch.sections.find((s) => isLimitsTitle(s.title));
    if (misplaced) fail(`“${misplaced.title}”: write limits in the limits list, or give the section another title`);
    const kept = doc.sections.filter((s) => isLimitsTitle(s.title));
    const next = patch.sections.slice(0, 40).map((s) => ({ title: s.title == null ? null : oneLine(s.title, 80) || 'Notes', body: clean(s.body, 20000) }))
      .filter((s) => !isLimitsTitle(s.title) && (s.title || s.body));
    // the intro (no title) goes first, the limits section stays where it is in the file
    const at = doc.sections.filter((s) => s.title).findIndex((s) => isLimitsTitle(s.title));
    const titled = next.filter((s) => s.title);
    titled.splice(Math.max(at, 0), 0, ...kept);
    doc.sections = [...next.filter((s) => !s.title), ...titled];
  }
  if (Array.isArray(patch.limits)) {
    const lines = patch.limits.map((l) => oneLine(l, 2000)).filter(Boolean).slice(0, 50);
    const at = doc.sections.findIndex((s) => isLimitsTitle(s.title));
    const sec = { title: at >= 0 ? doc.sections[at].title : 'Limits (always follow)', body: lines.map((l) => `- ${l}`).join('\n') };
    if (lines.join('\n') === limitLines(doc).join('\n')) { /* unchanged: leave the section text alone */ } else if (at >= 0) {
      if (lines.length) doc.sections[at] = sec; else doc.sections.splice(at, 1);
    } else if (lines.length) {
      const introAt = doc.sections.findIndex((s) => !s.title);
      doc.sections.splice(introAt >= 0 ? introAt + 1 : 0, 0, sec);
    }
  }
  fs.writeFileSync(file, formatAgent(doc));
  writeJson(projectFile(project), pj);
  return { project, agent };
}

/** The office's own rules (office/<file>.md): all sections. No frontmatter. */
const OFFICE_RULES = new Set(['rehber', 'menecer']);
const officeRulesFile = (which) => path.join(ROOT, 'office', `${OFFICE_RULES.has(which) ? which : fail('Unknown rules file')}.md`);
export const readOfficeRules = (which) => {
  try { return parseAgent(fs.readFileSync(officeRulesFile(which), 'utf8')).sections; } catch { return []; }
};
export function updateOfficeRules(which, sections) {
  const file = officeRulesFile(which);
  if (!fs.existsSync(file)) fail(`No rules file: office/${which}.md`);
  const next = (Array.isArray(sections) ? sections : []).slice(0, 40)
    .map((s) => ({ title: s.title == null ? null : oneLine(s.title, 80) || 'Notes', body: clean(s.body, 20000) })).filter((s) => s.title || s.body);
  if (!next.length) fail('Rules cannot be empty');
  fs.writeFileSync(file, next.map((s) => (s.title ? `## ${s.title}\n${s.body}`.trim() : s.body)).join('\n\n') + '\n');
}

/** Folders inside a project's connected folder, for the New agent form's Work folder list: two levels deep,
 *  relative paths ("ios", "apps/web"); hidden, dependency and build folders are left out. No connected folder → []. */
const SKIP_DIRS = new Set(['node_modules', 'Pods', 'DerivedData', 'build', 'dist', 'out', 'target', 'vendor', 'venv', '__pycache__', 'coverage', 'tmp']);
export function listFolders(project, { depth = 2, max = 300 } = {}) {
  checkId(project, 'Project');
  const root = readLinks()[project];
  if (!root) return [];
  const out = [];
  const walk = (rel, level) => {
    let entries = [];
    try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (out.length >= max) return;
      if (!e.isDirectory() || e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.name.endsWith('.xcodeproj') || e.name.endsWith('.xcworkspace')) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      out.push(r);
      if (level < depth) walk(r, level + 1);
    }
  };
  walk('', 1);
  return out;
}

export function listTemplates() {
  try { return fs.readdirSync(TEMPLATES).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort(); } catch { return []; }
}

/**
 * New agent: a worker in project.json, agents/<id>.md from a template.
 * { project, name, role, id?, template?, dir?, description?, teamLead?, instructions? }
 * template "custom": the rules are your own text (instructions); only the intro line and the basic limits come from "generic".
 */
export function addAgent({ project, name, role, id, template = 'generic', dir, description, teamLead = false, instructions }) {
  const pj = readProject(project);
  name = oneLine(name, 40) || fail('Name is required');
  role = oneLine(role, 60) || 'Team member';
  id = checkId(id || slug(role) || slug(name), 'Agent id');
  const people = pj.people ?? (pj.people = []);
  if (people.some((p) => p.agent === id)) fail(`Agent "${id}" already exists in ${project}`);
  dir = dir ? String(dir).trim().replace(/^\/+|\/+$/g, '') : '';
  if (dir && (dir.includes('..') || path.isAbsolute(dir))) fail('Work folder must be a folder inside the project');

  const own = template === 'custom' ? clean(instructions, 20000).trim() || fail('Custom agent: write its instructions') : null;
  const tpl = listTemplates().includes(template) ? template : 'generic';
  const room = pj.room ?? project;
  const fill = (t) => t.replaceAll('{{name}}', name).replaceAll('{{role}}', role).replaceAll('{{id}}', id)
    .replaceAll('{{room}}', room).replaceAll('{{folder}}', dir ? `\`${dir}/\`` : 'the project folder')
    .replaceAll('{{folderPlain}}', dir || '.');
  const doc = parseAgent(fill(fs.readFileSync(path.join(TEMPLATES, `${tpl}.md`), 'utf8')));
  if (own) {
    const mine = parseAgent(`\n${own}`).sections.map((s) => ({ ...s, title: s.title ?? 'Instructions' }));
    const limits = doc.sections.find((s) => isLimitsTitle(s.title));
    // a limits section of your own is added to the basic limits
    for (const s of mine.filter((x) => isLimitsTitle(x.title))) limits.body = `${limits.body}\n${s.body}`.trim();
    doc.sections = [...doc.sections.filter((s) => !s.title || s === limits), ...mine.filter((s) => !isLimitsTitle(s.title))];
  }
  fmSet(doc.fm, 'name', id);
  if (description) fmSet(doc.fm, 'description', oneLine(description, 600));
  if (!fmGet(doc.fm, 'model')) fmSet(doc.fm, 'model', 'inherit');
  if (!fmGet(doc.fm, 'effort')) fmSet(doc.fm, 'effort', 'high');
  fs.mkdirSync(agentsDir(project), { recursive: true });
  fs.writeFileSync(agentFile(project, id), formatAgent(doc));

  const n = people.filter((p) => p.agent !== 'main').length;
  if (teamLead) for (const p of people) delete p.teamLead;
  people.push({
    agent: id, name, role, ...(dir ? { dir } : {}),
    ...(teamLead ? { teamLead: true, row: 2 } : { row: 1 }),
    shirt: pick(SHIRTS, n), skin: pick(SKINS, n + 1), hair: pick(HAIRS, n + 2), model: pick(MODELS, n), variant: '01_A',
  });
  writeJson(projectFile(project), pj);
  return { project, agent: id, file: path.relative(ROOT, agentFile(project, id)) };
}

/** Removes an agent: takes it out of project.json, moves the .md file to agents/.removed/ (it can be brought back). */
export function removeAgent(project, agent) {
  checkId(agent, 'Agent');
  const pj = readProject(project);
  const before = (pj.people ?? []).length;
  pj.people = (pj.people ?? []).filter((p) => p.agent !== agent);
  if (pj.people.length === before) fail(`No agent "${agent}" in ${project}`);
  const file = agentFile(project, agent);
  if (fs.existsSync(file)) {
    const bin = path.join(agentsDir(project), '.removed');
    fs.mkdirSync(bin, { recursive: true });
    fs.renameSync(file, path.join(bin, `${agent}-${Date.now()}.md`));
  }
  writeJson(projectFile(project), pj);
  return { project, agent };
}

/** New project (room): projects/<id>/project.json + office.json → rooms. To connect a folder: scripts/connect.mjs */
export function addProject({ id, room }) {
  room = oneLine(room, 40) || fail('Room name is required');
  id = checkId(id || slug(room), 'Project id');
  if (fs.existsSync(projectFile(id))) fail(`Project "${id}" already exists`);
  const o = readOffice();
  // the Boss is the same person in every room: the look is taken from an existing project
  const boss = listProjects().map((p) => readJson(projectFile(p)).people?.find((x) => x.agent === 'main')).find(Boolean);
  fs.mkdirSync(agentsDir(id), { recursive: true });
  writeJson(projectFile(id), {
    room,
    people: [boss ? { ...boss, ...(o.bossName ? { name: o.bossName } : {}) } : { agent: 'main', name: o.bossName || 'The Boss', role: 'Office boss', shirt: '#2b2f3a', skin: '#ecbd96', hair: '#3a2a20', pants: '#22252c', model: 'Boss_Male_01', variant: '01_A' }],
  });
  o.rooms = [...new Set([...(o.rooms ?? []), room])];
  writeJson(OFFICE_FILE, o);
  return { id, room, dir: path.relative(ROOT, projectDir(id)) };
}

/** Whether a project can be taken out of the office (it exists and is not the last one). */
export function checkProjectRemovable(project) {
  checkId(project, 'Project');
  if (!fs.existsSync(projectFile(project))) fail(`No project "${project}"`);
  if (listProjects().length <= 1) fail('The office needs at least one project');
}

/** Takes a project (room) out of the office. Its own folder on the computer is never touched (disconnect it first:
 *  scripts/connect.mjs --off). The team and their rules move to projects/.removed/<id>-<time>/ so they can be brought
 *  back; the room leaves office.json and the Boss's routing lines for it are dropped. */
export function removeProject(project) {
  checkProjectRemovable(project);
  const room = readJson(projectFile(project)).room ?? project;
  try { updateRouting(project, room, []); } catch {}
  const o = readOffice();
  o.rooms = (o.rooms ?? []).filter((r) => r !== room);
  writeJson(OFFICE_FILE, o);
  const bin = path.join(PROJECTS, '.removed');
  fs.mkdirSync(bin, { recursive: true });
  fs.renameSync(projectDir(project), path.join(bin, `${project}-${Date.now()}`));
  return { project, room };
}

export function listProjectsWithPeople() {
  try {
    return fs.readdirSync(PROJECTS).filter((n) => fs.existsSync(projectFile(n))).sort().map((id) => {
      const pj = readJson(projectFile(id));
      return { id, room: pj.room ?? id, people: (pj.people ?? []).filter((p) => p.agent !== 'main') };
    });
  } catch { return []; }
}

/** The Boss's routing rules (office/rehber.md → **Room** (`id`): bullets). lines: string[] */
export function updateRouting(project, room, lines) {
  checkId(project, 'Project');
  const file = path.join(ROOT, 'office', 'rehber.md');
  let text = fs.readFileSync(file, 'utf8');
  const items = (lines ?? []).map((l) => oneLine(l, 300)).filter(Boolean).slice(0, 30);
  const block = items.length ? `**${oneLine(room, 40)}** (\`${project}\`):\n${items.map((l) => `- ${l}`).join('\n')}\n` : '';
  const re = new RegExp(`\\*\\*[^*]+\\*\\*\\s*\\(\`${project}\`\\):?\\s*\\n(?:\\s*-\\s.*\\n?)*\\n?`);
  if (re.test(text)) text = text.replace(re, block ? `${block}\n` : '');
  else if (block) {
    const anchor = text.search(/^(?:If asked about a project that is not in the list|Siyahıda olmayan layihə)/m);
    text = anchor >= 0 ? `${text.slice(0, anchor)}${block}\n${text.slice(anchor)}` : `${text.trimEnd()}\n\n${block}`;
  }
  fs.writeFileSync(file, text);
}
