// Gemini: Google's official Antigravity CLI (agy), over the Agent Client Protocol (ACP) — https://antigravity.google/docs/cli/acp
//
// Just as the office runs Claude Code for Claude and Codex for ChatGPT, here it runs Google's own agy. You sign in
// with your Google account ("Continue with Google"), usage counts against your Google AI plan's limits (Free, Pro, Ultra).
// Google allows this: running unmodified agy from another program over ACP (antigravity.google/docs/faq).
//
// - Installed only when the user asks (install()): from Google's own server, SHA-512 checked,
//   placed in .runtime/gemini/bin/agy (shell files and PATH are not touched). When the office starts, a newer version replaces it (update()).
// - Sign-in lives in agy itself (macOS Keychain, ~/.gemini): every program running agy on this computer sees the same account.
// - The computer's environment variables (API keys) are not passed on, only the usual ones (PATH, HOME...).
// - Converts events to the Claude Agent SDK format so tasks.mjs works with every AI using the same code.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { HOST, PORT, RUNTIME } from '../lib.mjs';
import { registerTools, unregisterTools } from './officemcp.mjs';
import { newer, parse } from './claude-engine.mjs';

export const PREFIX = 'gemini/'; // model id: "gemini/gemini-4-neon"
const BASE = path.join(RUNTIME, 'gemini');
const CHATS = path.join(BASE, 'chats');
// MY_OFFICE_AGY_BIN: for testing (to try this part of the office without signing in)
const BIN = process.env.MY_OFFICE_AGY_BIN || path.join(BASE, 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
const MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';

const baseEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => /^(HOME|PATH|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_.*|TERM)$/.test(k)));
const plainError = (message) => Object.assign(new Error(message), { plain: true });
const run = (args, timeout = 30_000) => new Promise((resolve) => execFile(BIN, args, { env: baseEnv(), timeout },
  (e, out, err) => resolve({ code: e ? (e.code ?? 1) : 0, out: String(out ?? ''), err: String(err ?? '') })));

// ---------- install (as Google's install.sh does, but without touching shell settings) ----------
const installed = () => fs.existsSync(BIN);
let installing = null;
function platform() {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  if (!arch || !['darwin', 'linux'].includes(process.platform)) throw plainError('Gemini (Antigravity CLI) can only be connected on macOS and Linux for now');
  return `${process.platform}_${arch}`;
}
function install() {
  if (installed()) return Promise.resolve();
  return (installing ??= release().then(download).finally(() => { installing = null; }));
}
async function release() {
  const manifest = await (await fetch(`${MANIFESTS}/${platform()}.json`, { signal: AbortSignal.timeout(15_000) })).json();
  if (!manifest?.url || !manifest?.sha512) throw new Error('Could not read the Antigravity CLI release info');
  return manifest;
}
async function download(manifest) {
  const res = await fetch(manifest.url);
  if (!res.ok) throw new Error(`Antigravity CLI download failed (HTTP ${res.status})`);
  const data = Buffer.from(await res.arrayBuffer());
  if (crypto.createHash('sha512').update(data).digest('hex') !== manifest.sha512) throw new Error('The downloaded file\'s SHA-512 does not match: install stopped');
  const dl = path.join(BASE, 'download');
  fs.mkdirSync(dl, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.dirname(BIN), { recursive: true, mode: 0o700 });
  try {
    let file = path.join(dl, 'agy');
    if (/\.tar\.gz(\?|$)/.test(manifest.url)) {
      fs.writeFileSync(path.join(dl, 'agy.tar.gz'), data);
      await new Promise((ok, no) => execFile('tar', ['-xzf', path.join(dl, 'agy.tar.gz'), '-C', dl, 'antigravity'], (e) => (e ? no(e) : ok())));
      file = path.join(dl, 'antigravity');
    } else fs.writeFileSync(file, data);
    fs.chmodSync(file, 0o755);
    // the new file must run before it replaces the old one
    await new Promise((ok, no) => execFile(file, ['--version'], { env: baseEnv(), timeout: 30_000 }, (e) => (e ? no(new Error('The downloaded Antigravity CLI does not run')) : ok())));
    fs.renameSync(file, BIN);
  } finally { fs.rmSync(dl, { recursive: true, force: true }); }
}

// Called when the office starts. Returns { from, to } if a newer version is now in use, null if there is nothing to do.
// A running chat keeps the old program until it is over: the file is replaced, not the process.
async function update() {
  if (process.env.MY_OFFICE_AGY_BIN || !installed() || !(await account())) return null;
  const manifest = await release();
  const from = parse((await run(['--version'])).out), to = parse(manifest.version);
  if (!from || !to || !newer(to, from)) return null;
  await (installing ??= download(manifest).finally(() => { installing = null; }));
  modelsCache = null; accountCache = null;
  if (!live.size && !starting) { const s = server; server = null; s?.child.kill(); }
  return { from: from.join('.'), to: to.join('.') };
}

// ---------- agy acp (one process, all chats) ----------
let server = null;   // { child, call(method, params), notify(method, params), reply, ready }
let starting = null;
const live = new Map(); // session id → Query

function ensure() {
  if (server?.ready) return Promise.resolve(server);
  return (starting ??= (async () => {
    if (!installed()) throw plainError('Gemini is not connected: in the office settings, “AI accounts” → “Sign in to Gemini”');
    fs.mkdirSync(BASE, { recursive: true, mode: 0o700 });
    const child = spawn(BIN, ['acp', '--disable-telemetry'], { cwd: BASE, stdio: ['pipe', 'pipe', 'pipe'], env: baseEnv() });
    const pending = new Map();
    let next = 0, dead = false;
    const write = (m) => { if (!dead) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
    const me = {
      child, ready: false,
      call: (method, params = {}) => new Promise((resolve, reject) => {
        if (dead) return reject(new Error('Gemini disconnected'));
        const id = ++next;
        pending.set(id, { resolve, reject, method });
        write({ id, method, params });
      }),
      notify: (method, params = {}) => write({ method, params }),
      reply: (id, result) => write({ id, result }),
      fail: (id, message) => write({ id, error: { code: -32603, message } }),
    };
    child.stdin.on('error', () => {});
    child.stderr.on('data', () => {}); // agy writes its own log to stderr
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.id != null && !m.method) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(Object.assign(new Error(m.error.message ?? `${p.method} failed`), { code: m.error.code, data: m.error.data }));
        else p.resolve(m.result);
      } else if (m.method && m.id != null) {
        const q = live.get(m.params?.sessionId);
        if (!q) {
          // the chat is already closed: permission is not given
          if (m.method === 'session/request_permission') me.reply(m.id, { outcome: { outcome: 'cancelled' } });
          else me.fail(m.id, 'the chat is closed');
        } else q.request(m).catch((e) => me.fail(m.id, e.message));
      } else if (m.method === 'session/update') live.get(m.params?.sessionId)?.update(m.params.update ?? {});
    });
    const gone = () => {
      if (dead) return;
      dead = true;
      for (const p of pending.values()) p.reject(new Error('Gemini disconnected'));
      pending.clear();
      if (server === me) server = null;
      for (const q of [...live.values()]) q.lost('Gemini (Antigravity CLI) disconnected');
    };
    child.on('error', gone);
    child.on('exit', gone);
    server = me;
    try {
      await me.call('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'my-office', title: 'My Office', version: '1.0.0' } });
    } catch (e) { try { child.kill(); } catch {} server = null; throw e; }
    me.ready = true;
    return me;
  })().finally(() => { starting = null; }));
}
process.on('exit', () => { try { server?.child.kill(); } catch {} });

// ---------- account ----------
// "agy login --status" reports the account (agy's own local sign-in); agy reports the plan itself when a session opens
const TIER = path.join(BASE, 'plan.json');
const readTier = () => { try { return JSON.parse(fs.readFileSync(TIER, 'utf8')); } catch { return null; } };
function saveTier(email, plan) {
  if (!plan) return;
  try { fs.mkdirSync(BASE, { recursive: true, mode: 0o700 }); fs.writeFileSync(TIER, JSON.stringify({ email, plan }), { mode: 0o600 }); } catch {}
}
let accountCache = null; // { t, value }
async function account() {
  if (!installed()) return null;
  if (accountCache && Date.now() - accountCache.t < 30_000) return accountCache.value;
  const r = await run(['login', '--status']);
  const email = r.code === 0 ? (/Signed in as (\S+)/.exec(r.out + r.err)?.[1] ?? 'signed in') : null;
  const t = readTier();
  const value = email ? { email, plan: t?.email === email ? t.plan : null } : null;
  accountCache = { t: Date.now(), value };
  return value;
}

let login = null; // { child, url, done, error }
async function startLogin() {
  await install();
  login?.child?.kill();
  // agy opens the sign-in page in the browser itself and receives the answer on localhost itself: only you type the password
  const child = spawn(BIN, ['login'], { env: baseEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const me = { child, url: null, done: false, error: null };
  login = me;
  accountCache = null;
  const read = (d) => {
    const s = String(d);
    me.url ??= /https:\/\/accounts\.google\.com\/\S+/.exec(s)?.[0] ?? null;
    const plan = /Signed in as (\S+) \(([^)]+)\)/.exec(s);
    if (plan) saveTier(plan[1], plan[2]);
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  child.on('exit', (code) => { Object.assign(me, { done: true, error: code === 0 ? null : 'sign-in failed or timed out' }); accountCache = null; modelsCache = null; });
  for (let i = 0; i < 20 && !me.url && !me.done; i++) await new Promise((r) => setTimeout(r, 250));
  return { opened: true, url: me.url };
}

// ---------- models ----------
// agy lists each model separately per thinking level (gemini-4-neon-high...): the list shows the base model, the level comes from the office's "effort"
let modelsCache = null; // read once per office start (and after a new sign-in)
async function models() {
  if (!installed()) return [];
  if (modelsCache) return modelsCache;
  const r = await run(['models'], 60_000);
  if (r.code !== 0) return [];
  const seen = new Map();
  for (const line of r.out.split('\n')) {
    const [id, name] = line.split('\t');
    if (!id || !name || !/^gemini-/.test(id) || /orchestrator/.test(id)) continue; // Claude/GPT are in agy too, but they connect with their own account
    const base = id.replace(/-(low|medium|high|xhigh)$/, '');
    if (!seen.has(base)) seen.set(base, name.replace(/\s*\([^)]*\)\s*$/, ''));
  }
  const list = [...seen].map(([id, name]) => ({ id: `${PREFIX}${id}`, name, images: true }));
  if (list.length) modelsCache = list;
  return list;
}

// ---------- office permission mode → agy ----------
const MODES = { acceptEdits: 'accept-edits', auto: 'auto', plan: 'plan' };
const LEVEL = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' };
const modelId = (m) => (String(m ?? '').startsWith(PREFIX) ? m.slice(PREFIX.length) : null);

const LIMIT_RE = /quota (reached|exceeded)|RESOURCE_EXHAUSTED|rate.?limit(ed| exceeded| reached)|usage limit|\b429\b/i;
function reason(e) {
  const text = String(e?.message ?? e ?? 'unknown error');
  if (/quota|RESOURCE_EXHAUSTED|rate.?limit|\b429\b/i.test(text)) return 'Your Google AI plan\'s Gemini limit is reached: write again a bit later or pick another AI';
  if (e?.code === -32000 || /auth|unauthenticated|\b401\b|sign.?in/i.test(text)) return 'Gemini sign-in is no longer valid: in the office settings, “AI accounts” → sign in to Gemini again';
  return text.slice(0, 300);
}

// tool names mapped to the names the office knows (what-changed card, activity feed, permission window)
const slim = (input) => Object.fromEntries(['file_path', 'path', 'pattern', 'url', 'description', 'command']
  .filter((k) => typeof input?.[k] === 'string').map((k) => [k, input[k].slice(0, 160)]));
const fileOf = (u) => u.rawInput?.Path ?? u.rawInput?.path ?? u.locations?.[0]?.path ?? null;
function toolOf(u) {
  const raw = u.rawInput ?? u.args ?? {};
  if (raw.ServerName && raw.ToolName) return { name: `mcp__${raw.ServerName}__${raw.ToolName}`, input: raw.Arguments ?? {}, office: raw.ServerName === 'office' };
  switch (u.kind) {
    case 'execute': return { name: 'Bash', input: { command: String(raw.CommandLine ?? raw.command ?? u.title ?? '') } };
    case 'edit': case 'delete': case 'move': return { name: 'Edit', input: { file_path: fileOf(u) ?? String(u.title ?? '') } };
    case 'read': return { name: 'Read', input: { file_path: fileOf(u) ?? String(u.title ?? '') } };
    case 'search': return { name: 'Grep', input: { pattern: String(raw.Query ?? raw.Pattern ?? raw.query ?? u.title ?? '') } };
    case 'fetch': return { name: 'WebFetch', input: { url: String(raw.Url ?? raw.url ?? u.title ?? '') } };
    default: return { name: u.name ?? 'Tool', input: { description: String(u.title ?? '') } };
  }
}
const readFile = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

// ---------- the chat's messages (for going back): agy gives no message ids, the office records them itself ----------
const chatFile = (sid) => path.join(CHATS, `${String(sid).replace(/[^\w-]/g, '')}.jsonl`);
function remember(sid, entry) {
  try { fs.mkdirSync(CHATS, { recursive: true, mode: 0o700 }); fs.appendFileSync(chatFile(sid), `${JSON.stringify(entry)}\n`, { mode: 0o600 }); } catch {}
}
function transcript(sid) {
  try { return fs.readFileSync(chatFile(sid), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

// ---------- one chat's stream (like the Claude Agent SDK's Query object) ----------
class Query {
  constructor({ prompt, options }) {
    Object.assign(this, { o: options, cwd: options.cwd, sid: null, out: [], wake: null, done: false, error: null });
    this.busy = false;            // a reply is being written
    this.queue = [];              // messages waiting for the reply to end (agy doesn't add messages to a running reply)
    this.text = null;             // { id, parts } — the text being written
    this.last = '';
    this.tools = new Map();       // toolCallId → { started, before }
    this.asks = new Map();        // request id → AbortController
    this.carry = null;            // went back: the old chat's text up to that point
    this.mcpKey = null;
    this.run(prompt).catch((e) => { this.error = e; this.end(); });
  }

  emit(m) { this.out.push({ session_id: this.sid, parent_tool_use_id: null, ...m }); this.wake?.(); }
  hook(hook, { input, ...extra }) { this.o.onHook?.({ hook, ...(input ? { input: slim(input) } : {}), session_id: this.sid, permission_mode: this.o.permissionMode, ...extra }); }
  end() {
    this.done = true;
    if (this.sid && live.get(this.sid) === this) live.delete(this.sid);
    if (this.mcpKey) unregisterTools(this.mcpKey);
    this.closeAsks();
    this.wake?.();
  }
  closeAsks() { for (const a of this.asks.values()) a.abort(); this.asks.clear(); }
  lost(why) { this.error = new Error(why); this.end(); }

  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.out.length) yield this.out.shift();
      if (this.error) throw this.error;
      if (this.done) return;
      await new Promise((r) => { this.wake = r; });
      this.wake = null;
    }
  }

  async open() {
    const o = this.o;
    const s = await ensure();
    if (!(await account())) throw plainError('Not signed in to Gemini: in the office settings (🕸 Map → You → Edit) “AI accounts” → “Sign in to Gemini”.');
    this.boss = typeof o.systemPrompt === 'string'; // the office's Boss: no file or command work, only office tools
    const tools = o.officeTools ?? [];
    if (tools.length) this.mcpKey = registerTools(tools);
    const mcpServers = this.mcpKey ? [{ type: 'http', name: 'office', url: `http://${HOST}:${PORT}/mcp/ai/${this.mcpKey}`, headers: [] }] : [];
    const append = [this.boss ? o.systemPrompt : o.instructions, o.permissionMode === 'plan' ? 'Plan mode: only read and plan. Do not change files.' : '']
      .filter(Boolean).join('\n\n');
    const meta = append ? { _meta: { antigravity: { systemPrompt: { append } } } } : {};
    let r;
    if (o.resume && !o.forkSession) {
      r = await s.call('session/resume', { sessionId: o.resume, cwd: this.cwd, mcpServers, ...meta });
      this.sid = r.sessionId ?? o.resume;
    } else {
      r = await s.call('session/new', { cwd: this.cwd, mcpServers, ...meta });
      this.sid = r.sessionId;
      // going back: agy can't split a session in the middle. A new session opens and the chat up to that point is given as text
      if (o.resume && o.forkSession) {
        const all = transcript(o.resume);
        const at = o.resumeSessionAt ? all.findIndex((x) => x.uuid === o.resumeSessionAt) : all.length - 1;
        const kept = all.slice(0, at + 1);
        for (const x of kept) remember(this.sid, x);
        const past = kept.map((x) => `${x.role === 'user' ? 'User' : 'You'}: ${String(x.text).slice(0, 1500)}`).join('\n\n');
        if (past) this.carry = `[Office note: the user went back to an earlier point of this chat. What was said up to that point:\n\n${past.slice(-20_000)}\n\nEnd of the earlier chat.]`;
      }
    }
    const tier = r?._meta?.antigravity?.tier?.name;
    if (tier) { const a = await account().catch(() => null); if (a?.email) saveTier(a.email, tier); }
    live.set(this.sid, this);
    const set = (configId, value) => s.call('session/set_config_option', { sessionId: this.sid, configId, value }).catch(() => {});
    if (modelId(o.model)) await set('model', modelId(o.model));
    if (LEVEL[o.effort]) await set('thought_level', LEVEL[o.effort]);
    await set('mode', this.boss ? 'default' : (MODES[o.permissionMode] ?? 'default'));
  }

  async run(prompt) {
    let first = true;
    for await (const m of prompt) {
      if (this.done) return;
      if (first) { await this.open(); first = false; }
      if (this.busy) this.queue.push(m);
      else this.send(m);
    }
    // the input stream closed: if the reply is done we release the chat, if not we wait for it to finish
    this.closing = true;
    if (!this.busy && !this.queue.length) this.end();
  }

  input(m) {
    const blocks = m.message.content;
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const prompt = [];
    const carry = this.carry;
    this.carry = null;
    if (text || carry) prompt.push({ type: 'text', text: carry ? `${carry}\n\n${text}` : text });
    for (const b of blocks.filter((x) => x.source?.data)) prompt.push({ type: 'image', mimeType: b.source.media_type, data: b.source.data });
    return { prompt, text };
  }

  async send(m) {
    const s = server;
    if (!s || this.done) return;
    const { prompt, text } = this.input(m);
    this.busy = true;
    this.last = '';
    this.hook('UserPromptSubmit', { prompt: text.slice(0, 400) });
    remember(this.sid, { role: 'user', uuid: m.uuid, text });
    this.emit({ type: 'command_lifecycle', state: 'started', command_uuid: m.uuid });
    this.emit({ type: 'system', subtype: 'init', model: this.o.model });
    let subtype, limit = null;
    try {
      const r = await s.call('session/prompt', { sessionId: this.sid, prompt });
      subtype = r?.stopReason === 'cancelled' ? 'interrupted'
        : r?.stopReason === 'max_tokens' ? 'the reply hit the model\'s limit and was cut off'
          : r?.stopReason === 'refusal' ? 'Gemini refused to answer this request' : 'success';
    } catch (e) {
      if (this.done) return;
      subtype = reason(e);
      if (subtype.startsWith('Your Google AI plan')) limit = { text: String(e?.message ?? e) };
    }
    this.flush();
    this.busy = false;
    this.closeAsks();
    // agy may also write the quota error as an ordinary reply ("⚠ Individual quota reached… Resets in 4h24m"):
    // a short reply that is only that message is a limit, not an answer
    if (subtype === 'success' && this.last.length < 600 && LIMIT_RE.test(this.last)) {
      limit = { text: this.last };
      subtype = 'Your Google AI plan\'s Gemini limit is reached';
    }
    if (subtype === 'success') this.hook('Stop', { result: this.last.slice(0, 800) });
    // the plan's limit: the office waits for the reset (or another AI) and continues by itself (tasks.mjs → limit)
    this.emit({ type: 'result', subtype, queued_turn_count: this.queue.length, ...(limit ? { limit } : {}) });
    if (this.queue.length) return this.send(this.queue.shift());
    if (this.closing) this.end();
  }

  // the text arrives in pieces: it is sent as one message when another event comes or the reply ends
  // (no message.id: the office's /goal guard counts consecutive text messages as Claude's goal loop)
  flush() {
    const t = this.text;
    this.text = null;
    const text = t?.parts.join('').trim();
    if (!text) return;
    this.last = text;
    const uuid = crypto.randomUUID();
    remember(this.sid, { role: 'assistant', uuid, text });
    this.emit({ type: 'assistant', uuid, message: { content: [{ type: 'text', text }] } });
  }

  update(u) {
    switch (u.sessionUpdate) {
      case 'agent_message_chunk': {
        const piece = u.content?.type === 'text' ? u.content.text : '';
        if (this.text && u.messageId && this.text.id !== u.messageId) this.flush();
        (this.text ??= { id: u.messageId, parts: [] }).parts.push(piece);
        return;
      }
      case 'usage_update':
        // how much of the model's context the chat uses (for the context counter)
        if (typeof u.used === 'number') this.emit({ type: 'assistant', message: { content: [], usage: { input_tokens: u.used, cache_read_input_tokens: 0 } } });
        return;
      case 'tool_call':
      case 'tool_call_update':
        return this.toolUpdate(u);
      default:
    }
  }

  toolUpdate(u) {
    const id = u.toolCallId;
    if (!id) return;
    let t = this.tools.get(id);
    if (!t) {
      this.flush();
      t = { started: false, before: null };
      this.tools.set(id, t);
    }
    const tool = toolOf(u);
    if (!t.started && u.status !== 'completed' && u.status !== 'failed') {
      t.started = true;
      // the file's content before the change (for the what-changed card)
      if (u.kind === 'edit') { const f = fileOf(u); if (f) t.before = { file: f, text: readFile(f) }; }
      this.hook('PreToolUse', { tool: tool.name, tool_use_id: id, input: tool.input });
    }
    if (u.status !== 'completed' && u.status !== 'failed') return;
    this.tools.delete(id);
    const failed = u.status === 'failed';
    if (u.kind === 'edit') {
      const diffs = (u.content ?? []).filter((c) => c.type === 'diff');
      const changes = diffs.length ? diffs.map((d) => ({ file: d.path, previous: d.oldText ?? null, content: d.newText ?? '' }))
        : [{ file: fileOf(u), previous: t.before?.text ?? null, content: readFile(fileOf(u)) ?? '' }];
      for (const [i, c] of changes.filter((x) => x.file).entries()) {
        const cid = i ? `${id}:${i}` : id;
        const input = { file_path: c.file, content: c.content, previous: c.previous };
        this.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: cid, name: 'Write', input }] } });
        this.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: cid, is_error: failed }] } });
        this.hook(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool: 'Write', tool_use_id: cid, input: { file_path: c.file } });
      }
      return;
    }
    this.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: tool.name, input: tool.input }] } });
    this.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] } });
    this.hook(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool: tool.name, tool_use_id: id, input: tool.input });
  }

  // ---------- permissions (agy asks → the office's permission window) ----------
  async request(m) {
    const s = server;
    if (m.method !== 'session/request_permission') return s?.fail(m.id, `the office doesn't recognize this request: ${m.method}`);
    const p = m.params ?? {};
    const options = p.options ?? [];
    const pick = (kinds) => options.find((x) => kinds.includes(x.kind))?.optionId;
    const answer = (allow) => {
      const optionId = allow ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always']);
      return s?.reply(m.id, optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } });
    };
    const tc = p.toolCall ?? {};
    const tool = toolOf({ ...tc, rawInput: tc.rawInput ?? tc.args });
    // the office's own tools (assign_task, ask_teammate) run without asking in Claude too
    if (tool.office) return answer(true);
    if (this.boss) return answer(false); // the Boss doesn't work with files or commands
    this.flush();
    const id = String(m.id);
    const ac = new AbortController();
    this.asks.set(id, ac);
    const r = await this.o.canUseTool(tool.name, tool.input, { toolUseID: tc.toolCallId, signal: ac.signal, mustAsk: ['delete', 'move'].includes(tc.kind) });
    if (!this.asks.delete(id)) return s?.reply(m.id, { outcome: { outcome: 'cancelled' } });
    return answer(r.behavior === 'allow');
  }

  // ---------- control ----------
  async interrupt() {
    if (this.sid && this.busy && server) server.notify('session/cancel', { sessionId: this.sid });
    const cancelled = this.queue.map((m) => m.uuid);
    this.queue = [];
    return { cancelled };
  }
  async stopTask() {}
  async applyFlagSettings() {}
  // agy 1.6.4 accepts a mode change in the middle of a reply but goes on asking until that reply ends (tested 2026-12-27):
  // false = "from the next message", when the session is set up again with the new mode
  async setPermissionMode() { return false; }
  close() {
    if (this.sid && this.busy && server) server.notify('session/cancel', { sessionId: this.sid });
    this.end();
  }
}

export const gemini = {
  id: 'gemini',
  label: 'Gemini',
  caps: { fast: false, rewindFiles: false, suggestions: false },
  query: (x) => new Query(x),
  async sessionMessages(sid) {
    return transcript(sid).map((x) => ({ type: x.role, uuid: x.uuid, parent_tool_use_id: null, message: { content: x.text } }));
  },
  async rewindFiles() { return { canRewind: false, error: 'Files can\'t be rewound in Gemini chats (only the chat)' }; },

  // ---------- connecting, account, models (panel and Map) ----------
  installed,
  update,
  async connect() { await install(); return models(); },
  stop() { const s = server; server = null; s?.child.kill(); login?.child?.kill(); },
  account,
  login: startLogin,
  loginState: () => (login ? { done: login.done, error: login.error } : null),
  models,
  // plan limits: "agy usage" reads them from the Google account itself, no message is sent.
  // Only the Gemini group: agy's Claude/GPT models aren't used here (those AIs connect with their own accounts)
  async usage() {
    if (!installed()) return { windows: [], note: 'Gemini is not connected' };
    const a = await account();
    if (!a) return { windows: [], note: 'Not signed in to Gemini' };
    const r = await run(['usage', '--json']);
    let data = null;
    try { data = JSON.parse(r.out).command?.data; } catch {}
    const group = (data?.groups ?? []).find((g) => /gemini/i.test(g.name ?? ''));
    if (!group) return { plan: a.plan, windows: [], note: 'Gemini did not report usage' };
    const label = (w) => (w === '5h' ? '5 hours' : w === 'weekly' ? 'Week' : String(w ?? 'Limit'));
    return {
      plan: a.plan,
      windows: (group.buckets ?? []).filter((b) => typeof b.remaining_fraction === 'number')
        .map((b) => ({ label: label(b.window), used: Math.round((1 - b.remaining_fraction) * 100), resetsAt: b.reset_time ?? null })),
    };
  },
};
