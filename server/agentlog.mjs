// Rəhbərin (və ya başqa agentin) sub-agent kimi ötürdüyü tapşırığın söhbəti.
// Belə tapşırıq işçinin öz söhbətində deyil, ötürənin sessiyasında gedir; Claude Code onun transkriptini
// ~/.claude/projects/<qovluq>/<sessiya>/subagents/agent-<id>.jsonl faylında saxlayır (yanında .meta.json: toolUseId).
// Paneldə işçiyə klik edəndə onun son işini (xəta ilə bitibsə, səbəbini də) göstərmək üçün oxuyuruq.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const MAX_FILE = 30_000_000;
const MAX_MSGS = 300;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

const found = new Map(); // toolUseId → transkript faylı (tapılan yer dəyişmir)

function subagentDirs(session) {
  let projectDirs = [];
  try { projectDirs = fs.readdirSync(PROJECTS); } catch { return []; }
  const out = [];
  for (const p of projectDirs) {
    const base = path.join(PROJECTS, p);
    let sessions;
    if (session) sessions = [session];
    else {
      try { sessions = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { continue; }
    }
    for (const s of sessions) {
      const dir = path.join(base, s, 'subagents');
      if (fs.existsSync(dir)) out.push(dir);
    }
  }
  return out;
}

function findTranscript(toolUseId, session) {
  if (found.has(toolUseId)) return found.get(toolUseId);
  // sessiya məlumdursa, əvvəl yalnız orada axtarırıq; tapılmasa — hər yerdə
  for (const dirs of session ? [subagentDirs(session), subagentDirs()] : [subagentDirs()]) {
    for (const dir of dirs) {
      let files;
      try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json')); } catch { continue; }
      for (const f of files) {
        try {
          const meta = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
          if (meta.toolUseId !== toolUseId) continue;
          const file = path.join(dir, f.replace(/\.meta\.json$/, '.jsonl'));
          found.set(toolUseId, file);
          return file;
        } catch {}
      }
    }
  }
  return null;
}

// alət çağırışının qısa təsviri (Claude Code-dakı kimi bir sətir)
function toolLine(name, input = {}) {
  const short = name.startsWith('mcp__') ? name.split('__').pop() : name;
  const arg = input.description || input.file_path || input.path || input.pattern || input.url || input.command || input.prompt || '';
  return `${short}${arg ? ` · ${cut(String(arg).replace(/\s+/g, ' '), 140)}` : ''}`;
}

// sessiyanın subagents/ qovluğundakı meta faylları: [{ agentId, meta }]
function metasIn(session) {
  const out = [];
  if (!session) return out;
  let projectDirs = [];
  try { projectDirs = fs.readdirSync(PROJECTS); } catch { return out; }
  for (const p of projectDirs) {
    const dir = path.join(PROJECTS, p, session, 'subagents');
    let files;
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json')); } catch { continue; }
    for (const f of files) {
      try { out.push({ agentId: f.replace(/^agent-/, '').replace(/\.meta\.json$/, ''), meta: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }); } catch {}
    }
  }
  return out;
}
/** Bu sessiyada həmin tapşırığı (tool_use id) icra edən sub-agentin id-si — SendMessage ilə davam etdirmək üçün */
export const agentIdIn = (session, toolUseId) => metasIn(session).find((x) => x.meta.toolUseId === toolUseId)?.agentId ?? null;
/** sub-agent id → onu başladan tapşırığın tool_use id-si (tarixçədəki qeyd) */
export const toolUseIdOf = (session, agentId) => metasIn(session).find((x) => x.agentId === agentId)?.meta.toolUseId ?? null;

/**
 * Söhbət əvvəlki mesaja qaytarılıb yeni sessiya kimi fork olunanda Claude sub-agentlərin transkriptlərini
 * yeni sessiyanın qovluğunda axtarır və tapmır ("No transcript found for agent ID") — limitə düşüb dayanan
 * işçini qaldığı yerdən davam etdirmək (SendMessage) mümkün olmur. Ona görə köhnə sessiyanın subagents/
 * qovluğunu yeni sessiyaya köçürürük (surət: iki söhbət bir-birinin faylını dəyişmir; olan fayla toxunmuruq).
 */
export function inheritSubagents(fromSession, toSession) {
  if (!fromSession || !toSession || fromSession === toSession) return 0;
  let projectDirs = [];
  try { projectDirs = fs.readdirSync(PROJECTS); } catch { return 0; }
  for (const p of projectDirs) {
    const src = path.join(PROJECTS, p, fromSession, 'subagents');
    if (!fs.existsSync(src)) continue;
    const dst = path.join(PROJECTS, p, toSession, 'subagents');
    let n = 0;
    fs.mkdirSync(dst, { recursive: true, mode: 0o700 });
    for (const f of fs.readdirSync(src)) {
      const to = path.join(dst, f);
      if (fs.existsSync(to)) continue;
      try { fs.copyFileSync(path.join(src, f), to); n++; } catch {}
    }
    return n;
  }
  return 0;
}

/**
 * Ötürülmüş tapşırığı işçinin öz söhbəti kimi davam etdirmək (Claude app-da sub-agenti ayrıca nişanda açmaq kimi):
 * sub-agentin transkripti yeni, adi sessiya faylına köçürülür (sessionId yeni, sidechain deyil), sonra o sessiya
 * "resume" ilə davam edir. Orijinal fayla toxunulmur. Qaytarır: köçürülən mesaj sayı, yoxsa 0 (transkript yoxdur).
 */
export function forkAgentTranscript(toolUseId, session, newSessionId) {
  const file = toolUseId && findTranscript(toolUseId, session);
  if (!file || fs.statSync(file).size > MAX_FILE) return 0;
  const dir = path.dirname(path.dirname(path.dirname(file))); // ~/.claude/projects/<qovluq>
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (String(e.type).startsWith('api-request')) continue; // yalnız jurnal, söhbətin hissəsi deyil
    delete e.agentId;
    if ('isSidechain' in e) e.isSidechain = false;
    if ('sessionId' in e) e.sessionId = newSessionId;
    out.push(JSON.stringify(e));
  }
  if (!out.length) return 0;
  fs.writeFileSync(path.join(dir, `${newSessionId}.jsonl`), `${out.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  return out.length;
}

const sessionFile = (session) => {
  let dirs = [];
  try { dirs = fs.readdirSync(PROJECTS); } catch { return null; }
  for (const p of dirs) {
    const f = path.join(PROJECTS, p, `${session}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return null;
};

/**
 * Köhnə söhbətin (Claude sessiyasının) paneldə göstəriləcək mesajları — ofisdə nişanı olmayan söhbəti yenidən
 * açmaq üçün (terminaldan, silinmiş və ya fork olunmuş söhbət). { found, messages: [{ role, text, t }] }
 */
export function readSessionChat(session) {
  const file = session && /^[\w-]+$/.test(session) && sessionFile(session);
  if (!file) return { found: false, messages: [] };
  if (fs.statSync(file).size > MAX_FILE * 2) return { found: true, messages: [{ role: 'note', text: 'Söhbət çox böyükdür — keçmiş mesajlar göstərilmir, amma Claude onu xatırlayır.' }] };
  const messages = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isSidechain || e.isMeta || e.isCompactSummary) continue;
    const t = Date.parse(e.timestamp) || undefined;
    const content = e.message?.content;
    const text = (typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).trim();
    if (!text || text.startsWith('<')) continue; // alət nəticələri, köməkçi xəbərləri, əmrlər
    if (e.type === 'user') messages.push({ role: 'user', text: cut(text.replace(/^\[Office (?:note|relay)[\s\S]*?\]\s*/, ''), 20_000), t });
    else if (!e.isApiErrorMessage) messages.push({ role: 'assistant', text: cut(text, 40_000), t });
  }
  return { found: true, messages: messages.slice(-MAX_MSGS) };
}

/** Sessiyanın surəti yeni id ilə (orijinala toxunulmur; terminalda hələ açıq ola bilər) + onun köməkçiləri */
export function copySession(fromSession, toSession) {
  const file = sessionFile(fromSession);
  if (!file) return 0;
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if ('sessionId' in e) e.sessionId = toSession;
    out.push(JSON.stringify(e));
  }
  if (!out.length) return 0;
  fs.writeFileSync(path.join(path.dirname(file), `${toSession}.jsonl`), `${out.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  try { inheritSubagents(fromSession, toSession); } catch {}
  return out.length;
}

/** { found, model, messages:[{ role: 'user'|'assistant'|'tools'|'error', text?, tools?, t }] } */
export function readAgentLog(toolUseId, session) {
  const file = toolUseId && findTranscript(toolUseId, session);
  if (!file) return { found: false, messages: [] };
  let raw;
  try {
    if (fs.statSync(file).size > MAX_FILE) return { found: true, messages: [{ role: 'error', text: 'Söhbət çox böyükdür, göstərilə bilmir.' }] };
    raw = fs.readFileSync(file, 'utf8');
  } catch { return { found: false, messages: [] }; }

  const messages = [];
  let model = null;
  const push = (m) => {
    const last = messages.at(-1);
    // ardıcıl alət çağırışları bir blokda
    if (m.role === 'tools' && last?.role === 'tools') { last.tools.push(...m.tools); return; }
    messages.push(m);
  };
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    // işləyən sub-agentə SendMessage ilə gələn mesaj (sizin paneldən yazdığınız da) transkriptdə "meta" kimi yazılır
    const relayed = e.type === 'user' && e.isMeta && e.origin?.kind === 'coordinator';
    if ((e.type !== 'user' && e.type !== 'assistant') || (e.isMeta && !relayed)) continue;
    const t = Date.parse(e.timestamp) || undefined;
    const content = e.message?.content;
    if (relayed) {
      const text = typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      const body = text.replace(/^The coordinator sent a message while you were working:\n/, '').replace(/\n+Address this before completing your current task\.\s*$/, '').trim();
      if (body) push({ role: 'user', relayed: true, text: cut(body, 20_000), t });
      continue;
    }
    if (e.type === 'user') {
      if (typeof content === 'string') { if (content.trim()) push({ role: 'user', text: cut(content, 20_000), t }); continue; }
      const text = (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (text) push({ role: 'user', text: cut(text, 20_000), t });
      continue;
    }
    if (e.isApiErrorMessage || e.error) {
      const text = (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      push({ role: 'error', text: text || `Xəta: ${e.error}`, t });
      continue;
    }
    // işçinin həqiqətən işlədiyi model (hər cavabda yazılır; sonuncunu götürürük)
    if (e.message?.model && e.message.model !== '<synthetic>') model = e.message.model;
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type === 'text' && b.text?.trim()) push({ role: 'assistant', text: cut(b.text, 40_000), t });
      else if (b.type === 'tool_use') push({ role: 'tools', tools: [toolLine(b.name, b.input)], t });
    }
  }
  return { found: true, model, messages: messages.slice(-MAX_MSGS) };
}

/**
 * Sessiyanın son kontekst ölçüsü (token): transkriptin sonundakı əsas söhbətin son cavabının usage-i.
 * Faylın yalnız sonu oxunur (2 MB). Sıxışdırmadan sonra hələ cavab yoxdursa, null.
 */
export function lastContext(session) {
  let projectDirs = [];
  try { projectDirs = fs.readdirSync(PROJECTS); } catch { return null; }
  for (const p of projectDirs) {
    const file = path.join(PROJECTS, p, `${session}.jsonl`);
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, 2_000_000);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      const lines = buf.toString('utf8').split('\n').reverse();
      for (const line of lines) {
        if (line.includes('"compact_boundary"')) return null;
        if (!line.includes('"usage"') || !line.includes('"type":"assistant"')) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (o.type !== 'assistant' || o.isSidechain) continue;
        const u = o.message?.usage;
        if (!u) continue;
        return (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) || null;
      }
      return null;
    } catch { /* bu qovluqda deyil */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return null;
}
