// Ofis xəritəsi (org graph): kim kimdir, kim kimə tabedir, kimin hansı qaydası və access-i var.
// Hər sorğuda fayllardan yenidən qurulur, ona görə həmişə canlıdır: agent/qayda dəyişəndə xəritə özü yenilənir.
//   Mənbələr: office.json, projects/*/project.json, projects/*/agents/*.md, office/rehber.md,
//   serverin sessiyalara verdiyi alətlər (office.mjs, tasks.mjs) və canlı vəziyyət (tasks.snapshot).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ROOT, agentsDir } from './lib.mjs';
import { officeSettings } from './building.mjs';
import { fillNames } from './names.mjs';
import { providerOf } from './providers/index.mjs';
import { officeAgentModel } from './office.mjs';
import { parseAgent, isLimitsTitle, limitLines, readOfficeRules, listTemplates, listDesigns } from './orgedit.mjs';

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const readRules = (f) => fillNames(read(f));
const home = (p) => (p && p.startsWith(os.homedir()) ? `~${p.slice(os.homedir().length)}` : p);

/** agent .md → { fm: {açar: dəyər}, body, sections: [{title, body}] } */
function parseMd(text) {
  const m = text.match(/^---\s*\n([\s\S]*?)\n---\s*\n?/);
  const fm = {};
  if (m) for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\w[\w-]*):\s*(.*)$/);
    if (kv) fm[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  const body = m ? text.slice(m[0].length) : text;
  const sections = [];
  let cur = { title: 'Giriş', body: [] };
  for (const line of body.split('\n')) {
    const h = line.match(/^#{1,3}\s+(.+)$/);
    if (h) { if (cur.body.join('').trim()) sections.push(cur); cur = { title: h[1].trim(), body: [] }; continue; }
    cur.body.push(line);
  }
  if (cur.body.join('').trim()) sections.push(cur);
  return { fm, body: body.trim(), sections: sections.map((s) => ({ title: s.title, body: s.body.join('\n').trim() })) };
}

/** rehber.md "İşçi seçmək": **Otaq** (`id`): altındakı bənd sətirləri — layihəyə iş necə yönləndirilir. */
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

/** Canlı vəziyyət: bu agentin söhbətləri, işləyirmi, son aktivlik. */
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
  const model = settings.model ?? 'standart';
  const effort = settings.effort ?? null;
  const nodes = [];
  const edges = [];
  const edge = (from, to, kind, label) => edges.push({ from, to, kind, label });

  // ---------- Siz ----------
  nodes.push({
    id: 'user', kind: 'owner', name: settings.ownerName || 'Siz', role: 'Ofisin sahibi', color: '#f5b544',
    summary: 'Bütün ofis sizə tabedir. İstənilən işçinin panelini açıb birbaşa danışa, işini dayandıra, geri qaytara və rejimini (icazələri) dəyişə bilərsiniz.',
    access: [
      { label: 'Hər kəsə birbaşa yazmaq', detail: 'Masaya klik → söhbət paneli', ok: true },
      { label: 'Təhlükəli addımları təsdiqləmək', detail: 'İşçi "default" rejimdə icazə soruşanda cavabı siz verirsiniz', ok: true },
      { label: 'Ofis ayarları', detail: 'office.json: model, effort, Chrome, kontekst pəncərəsi', ok: true },
    ],
    rules: [], limits: [],
  });

  // ---------- Rəhbər ----------
  const rehberMd = readRules(path.join(ROOT, 'office', 'rehber.md'));
  const rehber = parseMd(rehberMd);
  const routes = routingRules(rehberMd);
  const main = projects.find((p) => !p.error)?.people?.find((x) => x.agent === 'main');
  nodes.push({
    id: 'rehber', kind: 'boss', name: settings.bossName || main?.name || 'Rəhbər', role: 'Bütün ofisin Rəhbəri', color: main?.shirt ?? '#2b2f3a',
    summary: 'Heç bir layihəyə bağlı deyil. Tapşırığı alır, hansı layihə və işçiyə aid olduğunu seçir və assign_task ilə göndərir, işçi dərhal başlayır.',
    model: officeAgentModel(settings, 'main') ?? model, effort, rulesFile: 'office/rehber.md',
    edit: { rulesOf: 'rehber', sections: readOfficeRules('rehber'), model: officeAgentModel(settings, 'main') ?? 'inherit', modelAgent: 'main' },
    rules: rehber.sections,
    limits: ['Kod yazmır, fayl oxumur, əmr işlətmir', 'Layihə işini özü görmür — işçiyə verir', 'Siyahıda olmayan layihəyə (məs. qoşulmamış otaq) heç kimi göndərmir'],
    access: [
      { label: 'assign_task', detail: 'Tapşırığı istənilən layihənin istənilən işçisinə göndərir', ok: true },
      { label: 'Claude in Chrome', detail: 'Sizin Chrome-unuz — linkə baxmaq, səhifəni oxumaq', ok: chrome },
      { label: 'Fayllar / terminal', detail: 'Yoxdur (tools: [])', ok: false },
      { label: 'claude.ai konnektorları (Slack, Gmail…)', detail: 'Söndürülüb (token qənaəti)', ok: false },
      { label: 'Pluginlər, skill-lər, CLAUDE.md', detail: 'Yüklənmir (settingSources: [])', ok: false },
    ],
    live: liveOf(states, 'office', 'main'),
  });
  edge('user', 'rehber', 'command', 'tapşırıq verir');

  // ---------- Layihələr (otaqlar) və işçilər ----------
  const ok = projects.filter((p) => !p.error);
  const connected = new Set(ok.map((p) => p.room));
  for (const p of ok) {
    const pid = `p:${p.id}`;
    const people = (p.people ?? []).filter((x) => x.agent !== 'main');
    const skills = listDir(path.join(p.path, '.claude', 'skills'));
    const mcps = mcpNames(p.path);
    nodes.push({
      id: pid, kind: 'project', name: p.room ?? p.id, role: `Layihə · ${p.id}`, color: '#5b8def',
      summary: `${people.length} işçi. Qovluq: ${home(p.path)}`,
      path: home(p.path),
      rules: routes[p.id] ? [{ title: 'Rəhbər işi necə yönləndirir', body: routes[p.id].map((r) => `- ${r}`).join('\n') }] : [],
      limits: [],
      access: [
        { label: 'Layihə skill-ləri', detail: skills.length ? skills.join(', ') : 'yoxdur', ok: skills.length > 0 },
        { label: 'Layihə MCP serverləri (.mcp.json)', detail: mcps.length ? mcps.join(', ') : 'yoxdur', ok: mcps.length > 0 },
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
      const isClaude = providerOf(mdl).id === 'claude'; // Chrome, konnektorlar və skill-lər yalnız Claude işçilərindədir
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
          { label: `Fayllar və terminal (${({ claude: 'Claude Code', codex: 'Codex (ChatGPT)', gemini: 'Antigravity CLI (Gemini)' })[providerOf(mdl).id]} alətləri)`, detail: `İş qovluğu: ${ownDir}${person.dir ? ` (sessiya ${home(p.path)}-də başlayır, qaydalar onu öz qovluğu ilə məhdudlaşdırır)` : ''}`, ok: true },
          { label: 'Təhlükəli addımlarda icazə', detail: 'Söhbətin rejimindən asılıdır (default: soruşur; paneldən dəyişilir)', ok: true },
          { label: 'ask_teammate', detail: mates.length ? `Yaza bilər: ${mates.map((x) => x.name).join(', ')}` : 'Komanda yoldaşı yoxdur', ok: mates.length > 0 },
          ...(person.teamLead ? [{ label: 'Komandaya iş paylamaq', detail: 'Alt-agent (Task) kimi və ya ask_teammate ilə — hamıya tapşırıq verə bilər', ok: true }] : []),
          { label: 'Claude in Chrome', detail: 'Sizin Chrome-unuz (açdığı tab-ları sonda bağlayır)', ok: chrome && isClaude },
          { label: 'claude.ai konnektorları + pluginlər, skill-lər, CLAUDE.md', detail: isClaude ? 'Hesabınızdakı və layihədəki hər şey yüklənir' : 'Yalnız Claude ilə işləyən işçilərdə var', ok: isClaude },
          ...(isClaude && skills.length ? [{ label: 'Layihə skill-ləri', detail: skills.join(', '), ok: true }] : []),
        ],
        live: liveOf(states, p.id, person.agent),
        // xəritədə redaktə üçün: faylın öz bölmələri (## başlıqlar), qadağalar ayrıca
        edit: {
          description: md.fm.description ?? '',
          model: md.fm.model ?? 'inherit',
          limits: limitLines(doc),
          sections: doc.sections.filter((s) => !isLimitsTitle(s.title)),
        },
      });
      edge(pid, nid, 'member', '');
      if (lead && person !== lead) edge(`a:${p.id}:${lead.agent}`, nid, 'leads', 'iş paylayır');
      for (const m of mates) edge(nid, `a:${p.id}:${m.agent}`, 'ask', 'ask_teammate');
    }
  }

  // office.json-da adı olan, amma qoşulmamış otaqlar (hələ layihəsi olmayan otaq)
  for (const room of settings.rooms ?? []) {
    if (connected.has(room)) continue;
    const pid = `room:${room}`;
    nodes.push({
      id: pid, kind: 'project', name: room, role: 'Qoşulmayıb', color: '#7b8494', disconnected: true,
      summary: 'Otaq office.json-da var, amma layihə qoşulmayıb: işçisi yoxdur, Rəhbər bura tapşırıq göndərmir.',
      rules: [], limits: [], access: [],
    });
    edge('rehber', pid, 'assign', 'qoşulmayıb');
  }

  return {
    office: settings.name ?? 'Office',
    generated: Date.now(),
    defaults: { model, effort, chrome, compactWindow: settings.compactWindow ?? null },
    settings: { name: settings.name ?? '', ownerName: settings.ownerName ?? '', bossName: settings.bossName ?? '', design: settings.design ?? 'demo', model: settings.model ?? '' },
    templates: listTemplates(),
    designs: listDesigns(),
    nodes, edges,
  };
}
