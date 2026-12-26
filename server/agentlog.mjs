// The chat of a task the Boss (or another agent) handed off as a sub-agent.
// Such a task runs in the sender's session, not in the worker's own chat; Claude Code keeps its transcript in
// ~/.claude/projects/<folder>/<session>/subagents/agent-<id>.jsonl (next to it, .meta.json: toolUseId).
// We read it to show the worker's latest work (and the reason, if it ended with an error) when you click the worker in the panel.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PROJECTS = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
const MAX_FILE = 30_000_000;
const MAX_MSGS = 300;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n)}…` : s);

const found = new Map(); // toolUseId → transcript file (where it was found doesn't change)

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
  // if the session is known, search only there first; if not found — everywhere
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

// a short description of a tool call (one line, as in Claude Code)
function toolLine(name, input = {}) {
  const short = name.startsWith('mcp__') ? name.split('__').pop() : name;
  const arg = input.description || input.file_path || input.path || input.pattern || input.url || input.command || input.prompt || '';
  return `${short}${arg ? ` · ${cut(String(arg).replace(/\s+/g, ' '), 140)}` : ''}`;
}

// meta files in the session's subagents/ folder: [{ agentId, meta }]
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
/** The id of the sub-agent running that task (tool_use id) in this session — to continue it with SendMessage */
export const agentIdIn = (session, toolUseId) => metasIn(session).find((x) => x.meta.toolUseId === toolUseId)?.agentId ?? null;
/** sub-agent id → the tool_use id of the task that started it (the note in the history) */
export const toolUseIdOf = (session, agentId) => metasIn(session).find((x) => x.agentId === agentId)?.meta.toolUseId ?? null;

/**
 * When a chat is taken back to an earlier message and forked as a new session, Claude looks for the sub-agents'
 * transcripts in the new session's folder and doesn't find them ("No transcript found for agent ID") — a worker that
 * stopped on a limit can't be continued from where it left off (SendMessage). So we copy the old session's subagents/
 * folder into the new session (a copy: the two chats don't change each other's files; existing files are left alone).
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
 * Continue a handed-off task as the worker's own chat (like opening a sub-agent in its own tab in the Claude app):
 * the sub-agent's transcript is copied into a new, regular session file (new sessionId, not a sidechain), then that
 * session continues with "resume". The original file is not touched. Returns: number of messages copied, or 0 (no transcript).
 */
export function forkAgentTranscript(toolUseId, session, newSessionId) {
  const file = toolUseId && findTranscript(toolUseId, session);
  if (!file || fs.statSync(file).size > MAX_FILE) return 0;
  const dir = path.dirname(path.dirname(path.dirname(file))); // ~/.claude/projects/<folder>
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (String(e.type).startsWith('api-request')) continue; // only a log entry, not part of the chat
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
 * The messages of an old chat (a Claude session) to show in the panel — to reopen a chat that has no tab in the
 * office (from the terminal, deleted or forked). { found, messages: [{ role, text, t }] }
 */
export function readSessionChat(session) {
  const file = session && /^[\w-]+$/.test(session) && sessionFile(session);
  if (!file) return { found: false, messages: [] };
  if (fs.statSync(file).size > MAX_FILE * 2) return { found: true, messages: [{ role: 'note', text: 'The chat is too large — past messages are not shown, but Claude remembers it.' }] };
  const messages = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if ((e.type !== 'user' && e.type !== 'assistant') || e.isSidechain || e.isMeta || e.isCompactSummary) continue;
    const t = Date.parse(e.timestamp) || undefined;
    const content = e.message?.content;
    const text = (typeof content === 'string' ? content : (content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n')).trim();
    if (!text || text.startsWith('<')) continue; // tool results, helper notices, commands
    if (e.type === 'user') messages.push({ role: 'user', text: cut(text.replace(/^\[Office (?:note|relay)[\s\S]*?\]\s*/, ''), 20_000), t });
    else if (!e.isApiErrorMessage) messages.push({ role: 'assistant', text: cut(text, 40_000), t });
  }
  return { found: true, messages: messages.slice(-MAX_MSGS) };
}

/** A copy of the session under a new id (the original isn't touched; it may still be open in a terminal) + its helpers */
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
    if (fs.statSync(file).size > MAX_FILE) return { found: true, messages: [{ role: 'error', text: 'The chat is too large to show.' }] };
    raw = fs.readFileSync(file, 'utf8');
  } catch { return { found: false, messages: [] }; }

  const messages = [];
  let model = null;
  const push = (m) => {
    const last = messages.at(-1);
    // consecutive tool calls go in one block
    if (m.role === 'tools' && last?.role === 'tools') { last.tools.push(...m.tools); return; }
    messages.push(m);
  };
  for (const line of raw.split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    // a message sent to a running sub-agent with SendMessage (including what you write from the panel) is recorded as "meta" in the transcript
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
      push({ role: 'error', text: text || `Error: ${e.error}`, t });
      continue;
    }
    // the model the worker actually ran on (written in every reply; we take the last one)
    if (e.message?.model && e.message.model !== '<synthetic>') model = e.message.model;
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type === 'text' && b.text?.trim()) push({ role: 'assistant', text: cut(b.text, 40_000), t });
      // short notes between tool calls come as a thinking block with text (private reasoning comes empty)
      else if (b.type === 'thinking' && b.thinking?.trim()) push({ role: 'assistant', text: cut(b.thinking.trim(), 40_000), t });
      else if (b.type === 'tool_use') push({ role: 'tools', tools: [toolLine(b.name, b.input)], t });
    }
  }
  return { found: true, model, messages: messages.slice(-MAX_MSGS) };
}

/**
 * The session's latest context size (tokens): the usage of the main chat's last reply at the end of the transcript.
 * Only the end of the file is read (2 MB). null if there is no reply yet after compaction.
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
    } catch { /* not in this folder */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  }
  return null;
}
