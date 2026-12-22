// The office Map (org graph): who is who, who reports to whom, who has which rules and access.
// Rebuilt from the files on every request, so it is always live: when an agent or rule changes, the Map updates itself.
//   Sources: office.json, projects/*/project.json, projects/*/agents/*.md, office/rehber.md,
//   the tools the server gives the sessions (office.mjs, tasks.mjs) and the live state (tasks.snapshot).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ROOT, agentsDir } from './lib.mjs';
import { officeSettings } from './building.mjs';
import { fillNames } from './names.mjs';
import { providerOf } from './providers/index.mjs';
import { officeAgentModel, agentEffort } from './office.mjs';
import { parseAgent, isLimitsTitle, limitLines, readOfficeRules, listTemplates, listDesigns } from './orgedit.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const readRules = (f) => fillNames(read(f));
const home = (p) => (p && p.startsWith(os.homedir()) ? `~${p.slice(os.homedir().length)}` : p);

/** agent .md → { fm: {key: value}, body, sections: [{title, body}] } */
function parseMd(text) {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  const fm = {};
  if (m) for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  const body = m ? text.slice(m[0].length) : text;
  const sections = [];
  let cur = { title: 'Intro', body: [] };
  for (const line of body.split('\n')) {
    const h = line.match(/^#{1,3}\s+(.+)$/);
    if (h) { if (cur.body.join('').trim()) sections.push(cur); cur = { title: h[1].trim(), body: [] }; continue; }
    cur.body.push(line);
  }
  if (cur.body.join('').trim()) sections.push(cur);
  return { fm, body: body.trim(), sections: sections.map((s) => ({ title: s.title, body: s.body.join('\n').trim() })) };
}

/** rehber.md "Choosing a worker": the bullet lines under **Room** (`id`): — how work is routed to a project. */
function routingRules(text) {
  const out = {};
  const re = /\*\*([^*]+)\*\*\s*\(`([\w-]+)`\):?\s*\n((?:\s*-\s.*\n?)+)/g;
  for (const m of text.matchAll(re)) out[m[2]] = m[3].split('\n').map((l) => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean);
  return out;
}

const listDir = (d) => { try { return fs.readdirSync(d).filter((x) => !x.startsWith('.')); } catch { return []; } };
function mcpNames(dir) {
  try { return Object.keys(JSON.parse(read(path.join(dir, '.mcp.json'))).mcpServers ?? {}); } catch { return []; }
}

/** Live state: this agent's chats, whether it is working, last activity. */
function liveOf(states, project, agent) {
  const mine = states.filter((s) => s.project === project && s.agent === agent);
  const running = mine.filter((s) => s.running || s.turn);
  const last = mine.reduce((a, s) => Math.max(a, s.t ?? 0), 0);
  return {
    convs: mine.length,
    working: running.length > 0,
    helpers: mine.reduce((a, s) => a + (s.helpers?.length ?? 0), 0),
    current: running[0]?.title ?? null,
    lastActive: last || null,
    model: running[0]?.model ?? mine.sort((a, b) => (b.t ?? 0) - (a.t ?? 0))[0]?.model ?? null,
  };
}

export function buildOrg({ projects, states = [] }) {
  const settings = officeSettings();
  const chrome = settings.chrome !== false;
  const model = settings.model ?? 'default';
  const effort = settings.effort ?? null;
  const nodes = [];
  const edges = [];
  const edge = (from, to, kind, label) => edges.push({ from, to, kind, label });

  // ---------- You ----------
  nodes.push({
    id: 'user', kind: 'owner', name: settings.ownerName || 'You', role: 'Office owner', color: '#f5b544',
    summary: 'The whole office reports to you. You can open any worker\'s panel and talk to them directly, stop their work, rewind it and change their mode (permissions).',
    access: [
      { label: 'Write to anyone directly', detail: 'Click a desk → chat panel', ok: true },
      { label: 'Approve risky steps', detail: 'When a worker in "default" mode asks for permission, you answer', ok: true },
      { label: 'Office settings', detail: 'office.json: model, effort, Chrome, context window', ok: true },
    ],
    rules: [], limits: [],
  });

  // ---------- Boss ----------
  const rehberMd = readRules(path.join(ROOT, 'office', 'rehber.md'));
  const rehber = parseMd(rehberMd);
  const routes = routingRules(rehberMd);
  const main = projects.find((p) => !p.error)?.people?.find((x) => x.agent === 'main');
  nodes.push({
    id: 'rehber', kind: 'boss', name: settings.bossName || main?.name || 'Boss', role: 'Boss of the whole office', color: main?.shirt ?? '#2b2f3a',
    summary: 'Tied to no project. Takes the task, picks which project and worker it belongs to and sends it with assign_task; the worker starts at once.',
    model: officeAgentModel(settings, 'main') ?? model, effort: agentEffort(settings, 'office', 'main') ?? effort, rulesFile: 'office/rehber.md',
    edit: { rulesOf: 'rehber', sections: readOfficeRules('rehber'), model: officeAgentModel(settings, 'main') ?? 'inherit', effort: agentEffort(settings, 'office', 'main') ?? 'inherit', modelAgent: 'main', limitFallback: settings.agentLimitFallbacks?.main ?? 'inherit', limitFallbackEffort: settings.agentLimitFallbackEfforts?.main ?? 'inherit' },
    rules: rehber.sections,
    limits: ['Does not write code, read files or run commands', 'Does not do project work itself — gives it to a worker', 'Sends no one to a project that is not in the list (e.g. a room that is not connected)'],
    access: [
      { label: 'assign_task', detail: 'Sends a task to any worker in any project', ok: true },
      { label: 'Claude in Chrome', detail: 'Your Chrome — open a link, read a page', ok: chrome },
      { label: 'Files / terminal', detail: 'None (tools: [])', ok: false },
      { label: 'claude.ai connectors (Slack, Gmail…)', detail: 'Turned off (saves tokens)', ok: false },
      { label: 'Plugins, skills, CLAUDE.md', detail: 'Not loaded (settingSources: [])', ok: false },
    ],
    live: liveOf(states, 'office', 'main'),
  });
  edge('user', 'rehber', 'command', 'gives tasks');

  // ---------- Projects (rooms) and workers ----------
  const ok = projects.filter((p) => !p.error);
  const connected = new Set(ok.map((p) => p.room));
  for (const p of ok) {
    const pid = `p:${p.id}`;
    const people = (p.people ?? []).filter((x) => x.agent !== 'main');
    const skills = listDir(path.join(p.path, '.claude', 'skills'));
    const mcps = mcpNames(p.path);
    nodes.push({
      id: pid, kind: 'project', name: p.room ?? p.id, role: `Project · ${p.id}`, color: '#5b8def',
      summary: `${people.length} ${people.length === 1 ? 'worker' : 'workers'}. Folder: ${home(p.path)}`,
      path: home(p.path),
      rules: routes[p.id] ? [{ title: 'How the Boss routes work', body: routes[p.id].map((r) => `- ${r}`).join('\n') }] : [],
      limits: [],
      access: [
        { label: 'Project skills', detail: skills.length ? skills.join(', ') : 'none', ok: skills.length > 0 },
        { label: 'Project MCP servers (.mcp.json)', detail: mcps.length ? mcps.join(', ') : 'none', ok: mcps.length > 0 },
      ],
      live: { working: people.some((x) => liveOf(states, p.id, x.agent).working) },
      edit: { id: p.id, routing: routes[p.id] ?? [] },
    });
    edge('rehber', pid, 'assign', 'assign_task');

    const lead = people.find((x) => x.teamLead);
    for (const person of people) {
      const nid = `a:${p.id}:${person.agent}`;
      const raw = read(path.join(agentsDir(p.id), `${person.agent}.md`));
      const md = parseMd(raw);
      const doc = parseAgent(raw);
      const mdl = md.fm.model && md.fm.model !== 'inherit' ? md.fm.model : model;
      const isClaude = providerOf(mdl).id === 'claude'; // Chrome, connectors and skills exist only for Claude workers
      const limitsSec = md.sections.filter((s) => isLimitsTitle(s.title));
      const limits = limitsSec.flatMap((s) => s.body.split('\n').filter((l) => /^\s*[-*\d]/.test(l)).map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, '').replace(/\*\*/g, '').trim())).filter(Boolean);
      const mates = people.filter((x) => x.agent !== person.agent);
      const ownDir = person.dir ? home(path.join(p.path, person.dir)) : home(p.path);
      nodes.push({
        id: nid, kind: person.teamLead ? 'lead' : 'worker', name: person.name ?? person.agent, role: person.role ?? person.agent,
        project: pid, agent: person.agent, color: person.shirt ?? '#3b82f6',
        summary: md.fm.description ?? '',
        model: mdl, effort: md.fm.effort ?? effort, rulesFile: `projects/${p.id}/agents/${person.agent}.md`,
        dir: ownDir,
        rules: md.sections,
        limits,
        access: [
          { label: `Files and terminal (${({ claude: 'Claude Code', codex: 'Codex (ChatGPT)', gemini: 'Antigravity CLI (Gemini)' })[providerOf(mdl).id]} tools)`, detail: `Work folder: ${ownDir}${person.dir ? ` (the session starts in ${home(p.path)}, the rules keep it to its own folder)` : ''}`, ok: true },
          { label: 'Permission for risky steps', detail: 'Depends on the chat\'s mode (default: asks; change it in the panel)', ok: true },
          { label: 'ask_teammate', detail: mates.length ? `Can write to: ${mates.map((x) => x.name).join(', ')}` : 'No teammates', ok: mates.length > 0 },
          ...(person.teamLead ? [{ label: 'Hand out work to the team', detail: 'As a sub-agent (Task) or with ask_teammate — can give tasks to everyone', ok: true }] : []),
          { label: 'Claude in Chrome', detail: 'Your Chrome (closes the tabs it opened when done)', ok: chrome && isClaude },
          { label: 'claude.ai connectors + plugins, skills, CLAUDE.md', detail: isClaude ? 'Everything in your account and the project is loaded' : 'Only for workers that run on Claude', ok: isClaude },
          ...(isClaude && skills.length ? [{ label: 'Project skills', detail: skills.join(', '), ok: true }] : []),
        ],
        live: liveOf(states, p.id, person.agent),
        // for editing in the Map: the file's own sections (## headings), limits separately
        edit: {
          description: md.fm.description ?? '',
          model: md.fm.model ?? 'inherit',
          effort: md.fm.effort ?? 'inherit',
          limitFallbackEffort: md.fm.limitFallbackEffort ?? 'inherit',
          limitFallback: md.fm.limitFallback ?? 'inherit', // the backup AI at the plan limit ("inherit": off)
          limits: limitLines(doc),
          sections: doc.sections.filter((s) => !isLimitsTitle(s.title)),
        },
      });
      edge(pid, nid, 'member', '');
      if (lead && person !== lead) edge(`a:${p.id}:${lead.agent}`, nid, 'leads', 'hands out work');
      for (const m of mates) edge(nid, `a:${p.id}:${m.agent}`, 'ask', 'ask_teammate');
    }
  }

  // rooms named in office.json but not connected (a room with no project yet)
  for (const room of settings.rooms ?? []) {
    if (connected.has(room)) continue;
    const pid = `room:${room}`;
    nodes.push({
      id: pid, kind: 'project', name: room, role: 'Not connected', color: '#7b8494', disconnected: true,
      summary: 'The room is in office.json, but no project is connected: it has no workers and the Boss sends it no tasks.',
      rules: [], limits: [], access: [],
    });
    edge('rehber', pid, 'assign', 'not connected');
  }

  return {
    office: settings.name ?? 'Office',
    generated: Date.now(),
    defaults: { model, effort, chrome, compactWindow: settings.compactWindow ?? null },
    settings: { name: settings.name ?? '', ownerName: settings.ownerName ?? '', bossName: settings.bossName ?? '', design: settings.design ?? 'demo', model: settings.model ?? '',
      limitResume: settings.limitResume !== false },
    templates: listTemplates(),
    designs: listDesigns(),
    nodes, edges,
  };
}
