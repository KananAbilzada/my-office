// ChatGPT: OpenAI's official Codex engine (Codex App Server, https://developers.openai.com/codex/app-server).
//
// Just as the office runs Claude Code behind Claude, here it runs OpenAI's own Codex. You sign in with your ChatGPT
// account ("Sign in with ChatGPT"), usage counts against your plan's limits; the chat stays in the office's own window.
//
// - Installed only when the user asks (install()). When the office starts, a newer version is downloaded next to the old one
//   and replaces it only after a check that it still has everything the office calls (update()): the protocol may change.
// - Codex's own folder (.runtime/codex/home: sign-in, chats) is inside the office; ~/.codex is not touched.
// - The computer's environment variables (API keys) are not passed on, only the usual ones (PATH, HOME...).
// - Converts events to the Claude Agent SDK format so tasks.mjs works with both AIs using the same code.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { HOST, PORT, RUNTIME } from '../lib.mjs';
import { registerTools, unregisterTools } from './officemcp.mjs';
import { newer, parse } from './claude-engine.mjs';

const TESTED = '0.177.4'; // used for a first install if the latest version fails the check
const METHODS = ['initialize', 'account/login/start', 'account/rateLimits/read', 'account/read', 'model/list', 'thread/fork',
  'thread/read', 'thread/resume', 'thread/start', 'turn/interrupt', 'turn/start', 'turn/steer'];
export const PREFIX = 'chatgpt/'; // model id: "chatgpt/gpt-6.3-astra"
const BASE = path.join(RUNTIME, 'codex');
const APP = path.join(BASE, 'app');
const HOME_DIR = path.join(BASE, 'home');
// MY_OFFICE_CODEX_BIN: for testing (to try this part of the office without signing in)
const BIN = process.env.MY_OFFICE_CODEX_BIN || path.join(APP, 'node_modules', '.bin', process.platform === 'win32' ? 'codex.cmd' : 'codex');

const baseEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => /^(HOME|PATH|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_.*|TERM)$/.test(k)));

// ---------- install ----------
const installed = () => fs.existsSync(BIN);
let installing = null;
function install() {
  if (installed()) return Promise.resolve();
  return (installing ??= (async () => {
    const latest = await latestVersion().catch(() => null);
    if (latest) {
      try { await download(NEXT, latest); if (await works(NEXT)) return replace(); } catch { /* the tested version is installed */ }
    }
    await download(NEXT, TESTED);
    replace();
  })().finally(() => { installing = null; }));
}

const NEXT = path.join(BASE, 'app.next');
const binIn = (dir) => path.join(dir, 'node_modules', '.bin', path.basename(process.platform === 'win32' ? 'codex.cmd' : 'codex'));
const versionIn = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', '@openai', 'codex', 'package.json'), 'utf8')).version; } catch { return null; } };
async function latestVersion() {
  const r = await fetch('https://registry.npmjs.org/@openai/codex/latest', { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`npm registry: HTTP ${r.status}`);
  const { version } = await r.json();
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('npm registry: no release version');
  return version;
}
function download(dir, version) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"my-office-codex","private":true}\n');
  return new Promise((resolve, reject) => {
    execFile(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', `@openai/codex@${version}`, '--save-exact', '--no-audit', '--no-fund'],
      { cwd: dir, timeout: 10 * 60_000 }, (e, _out, err) => {
        if (e || !fs.existsSync(binIn(dir))) reject(new Error(`Codex install failed: ${String(err || e?.message || '').trim().slice(-300)}`));
        else resolve();
      });
  });
}
// The version describes its own protocol: every method the office calls must still be there. Runs in an empty folder, not with your sign-in
async function works(dir) {
  const tmp = fs.mkdtempSync(path.join(BASE, 'check-'));
  try {
    await new Promise((ok, no) => execFile(binIn(dir), ['app-server', 'generate-json-schema', '--out', path.join(tmp, 'schema')],
      { env: { ...baseEnv(), CODEX_HOME: tmp }, timeout: 60_000 }, (e) => (e ? no(e) : ok())));
    const schema = fs.readFileSync(path.join(tmp, 'schema', 'ClientRequest.json'), 'utf8');
    return METHODS.every((m) => schema.includes(`"${m}"`));
  } catch { return false; } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
function replace() {
  const old = path.join(BASE, 'app.old');
  fs.rmSync(old, { recursive: true, force: true });
  if (fs.existsSync(APP)) fs.renameSync(APP, old);
  try { fs.renameSync(NEXT, APP); } catch (e) { if (fs.existsSync(old)) fs.renameSync(old, APP); throw e; }
  fs.rmSync(old, { recursive: true, force: true });
}

// Called when the office starts. Returns { from, to } if a newer version is now in use, null if there is nothing to do.
async function update() {
  if (process.env.MY_OFFICE_CODEX_BIN || !installed() || !(await account())) return null;
  const from = versionIn(APP), to = await latestVersion();
  if (!parse(from) || !newer(parse(to), parse(from))) return null;
  const rejected = path.join(BASE, 'rejected-version'); // not downloaded again at every start
  try { if (fs.readFileSync(rejected, 'utf8').trim() === to) return null; } catch { /* none */ }
  if (versionIn(NEXT) !== to || !fs.existsSync(binIn(NEXT))) await download(NEXT, to);
  if (!(await works(NEXT))) {
    fs.writeFileSync(rejected, `${to}\n`);
    fs.rmSync(NEXT, { recursive: true, force: true });
    throw new Error(`${to} does not have everything the office needs, ${from} stays`);
  }
  // a chat is running: the downloaded version waits for the next start
  if (live.size || starting || installing) throw new Error(`${to} is ready, it will be used after the next restart (a chat is running)`);
  const s = server; server = null; s?.child.kill();
  replace();
  modelsCache = null; accountCache = null;
  return { from, to };
}

// ---------- app-server (one process, all chats) ----------
let server = null;   // { child, call(method, params), notify(method, params), ready }
let starting = null;
const live = new Map(); // thread id → Query
let login = null;       // { id, url, done, error }

function ensure() {
  if (server?.ready) return Promise.resolve(server);
  return (starting ??= (async () => {
    if (!installed()) throw Object.assign(new Error('ChatGPT is not connected: pick “＋ Add AI…” in the chat\'s model list'), { plain: true });
    fs.mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 });
    const child = spawn(BIN, ['app-server'], { cwd: BASE, stdio: ['pipe', 'pipe', 'pipe'], env: { ...baseEnv(), CODEX_HOME: HOME_DIR } });
    const pending = new Map();
    let next = 0, dead = false;
    const write = (m) => { if (!dead) child.stdin.write(`${JSON.stringify(m)}\n`); };
    const me = {
      child, ready: false,
      call: (method, params = {}) => new Promise((resolve, reject) => {
        if (dead) return reject(new Error('Codex disconnected'));
        const id = ++next;
        pending.set(id, { resolve, reject, method });
        write({ method, id, params });
      }),
      notify: (method, params = {}) => write({ method, params }),
      reply: (id, result) => write({ id, result }),
      fail: (id, message) => write({ id, error: { code: -32603, message } }),
    };
    child.stdin.on('error', () => {});
    child.stderr.on('data', () => {}); // Codex writes its own log to stderr
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.id != null && !m.method) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(Object.assign(new Error(m.error.message ?? `${p.method} failed`), { data: m.error.data }));
        else p.resolve(m.result);
      } else if (m.method && m.id != null) onRequest(me, m);
      else if (m.method) onNotification(m);
    });
    const gone = () => {
      if (dead) return;
      dead = true;
      for (const p of pending.values()) p.reject(new Error('Codex disconnected'));
      pending.clear();
      if (server === me) server = null;
      for (const q of [...live.values()]) q.lost('ChatGPT (Codex) disconnected');
    };
    child.on('error', gone);
    child.on('exit', gone);
    server = me;
    try {
      await me.call('initialize', { clientInfo: { name: 'my_office', title: 'My Office', version: '1.0.0' }, capabilities: { experimentalApi: true } });
      me.notify('initialized');
    } catch (e) { try { child.kill(); } catch {} server = null; throw e; }
    me.ready = true;
    return me;
  })().finally(() => { starting = null; }));
}
process.on('exit', () => { try { server?.child.kill(); } catch {} });

const threadOf = (p) => p?.threadId ?? p?.thread?.id ?? p?.turn?.threadId;

function onNotification({ method, params: p = {} }) {
  if (method === 'account/login/completed') {
    if (login && (!p.loginId || p.loginId === login.id)) Object.assign(login, { done: true, error: p.success ? null : (p.error ?? 'sign-in failed') });
    accountCache = null; modelsCache = null;
    return;
  }
  if (method === 'account/updated') { accountCache = null; modelsCache = null; return; }
  live.get(threadOf(p))?.on(method, p);
}

function onRequest(me, m) {
  const q = live.get(threadOf(m.params));
  if (!q) {
    // the chat is already closed: permission is not given
    if (/requestApproval$/.test(m.method)) return me.reply(m.id, m.method.includes('permissions') ? { permissions: {} } : { decision: 'decline' });
    if (m.method === 'mcpServer/elicitation/request') return me.reply(m.id, { action: 'decline', content: null });
    return me.fail(m.id, 'the chat is closed');
  }
  q.request(m).catch((e) => me.fail(m.id, e.message));
}

// ---------- account ----------
let modelsCache = null; // read once per office start (and after a new sign-in)
let accountCache = null; // { t, value }
async function account() {
  if (!installed()) return null;
  if (accountCache && Date.now() - accountCache.t < 30_000) return accountCache.value;
  const s = await ensure();
  const r = await s.call('account/read', { refreshToken: false });
  const a = r.account;
  const value = a ? { type: a.type, email: a.email ?? null, plan: a.planType ?? null } : null;
  accountCache = { t: Date.now(), value };
  return value;
}

// ---------- office permission mode → Codex ----------
// default: asks permission to write files and use the network (reading is free); acceptEdits/auto: writes in the project
// folder, asks for anything outside it; plan: read only. Boss: no file or command work, only office tools.
function permissionsFor(mode, boss) {
  if (boss || mode === 'plan') return { approvalPolicy: 'never', sandbox: 'read-only' };
  if (mode === 'acceptEdits' || mode === 'auto') return { approvalPolicy: 'on-request', sandbox: 'workspace-write' };
  return { approvalPolicy: 'on-request', sandbox: 'read-only' };
}
const sandboxPolicy = (sandbox, cwd) => (sandbox === 'workspace-write' ? { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false } : { type: 'readOnly' });
const EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const modelId = (m) => (String(m ?? '').startsWith(PREFIX) ? m.slice(PREFIX.length) : null);

const isLimit = (e) => {
  const info = e?.codexErrorInfo;
  return (typeof info === 'string' ? info : info && Object.keys(info)[0]) === 'usageLimitExceeded';
};

function reason(e) {
  const info = e?.codexErrorInfo;
  const kind = typeof info === 'string' ? info : info && Object.keys(info)[0];
  if (kind === 'usageLimitExceeded') return 'Your ChatGPT plan limit is reached: write again a bit later or pick another AI';
  if (kind === 'unauthorized' || info?.responseStreamDisconnected?.httpStatusCode === 401) return 'ChatGPT sign-in is no longer valid: in the office settings, “AI accounts” → sign in to ChatGPT again';
  if (kind === 'contextWindowExceeded') return 'the chat no longer fits in the model\'s memory: start a new chat';
  return String(e?.message ?? 'unknown error').slice(0, 300);
}

// tool names mapped to the names the office knows (what-changed card, activity feed, permission window)
const slim = (input) => Object.fromEntries(['file_path', 'path', 'pattern', 'url', 'description', 'command']
  .filter((k) => typeof input?.[k] === 'string').map((k) => [k, input[k].slice(0, 160)]));
const commandText = (c) => (Array.isArray(c) ? c.join(' ') : String(c ?? ''));
const textOf = (content) => (content ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');

// ---------- one chat's stream (like the Claude Agent SDK's Query object) ----------
class Query {
  constructor({ prompt, options }) {
    Object.assign(this, { o: options, cwd: options.cwd, sid: null, out: [], wake: null, done: false, error: null });
    this.turnId = null;
    this.last = '';
    this.failure = null;          // last error (the reason for a failed turn/completed)
    this.files = new Map();       // fileChange item id → changes (for the permission window)
    this.asks = new Map();        // request id → AbortController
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
    if (!(await account())) throw Object.assign(new Error('Not signed in to ChatGPT: in the office settings (🕸 Map → You → Edit) “AI accounts” → “Sign in to ChatGPT”.'), { plain: true });
    const boss = typeof o.systemPrompt === 'string'; // the office's Boss
    this.perm = permissionsFor(o.permissionMode, boss);
    const tools = o.officeTools ?? [];
    if (tools.length) this.mcpKey = registerTools(tools);
    const common = {
      cwd: this.cwd,
      ...(modelId(o.model) ? { model: modelId(o.model) } : {}),
      ...this.perm,
      developerInstructions: [boss ? o.systemPrompt : o.instructions, o.permissionMode === 'plan' ? 'Plan mode: only read and plan. Do not change files.' : '']
        .filter(Boolean).join('\n\n') || null,
      ...(this.mcpKey ? { config: { mcp_servers: { office: { url: `http://${HOST}:${PORT}/mcp/ai/${this.mcpKey}` } } } } : {}),
    };
    let r;
    if (o.resume && o.forkSession) {
      const lastTurnId = await turnOf(o.resume, o.resumeSessionAt);
      r = await s.call('thread/fork', { threadId: o.resume, ...(lastTurnId ? { lastTurnId } : {}), excludeTurns: true, ...common });
    } else if (o.resume) r = await s.call('thread/resume', { threadId: o.resume, excludeTurns: true, ...common });
    else r = await s.call('thread/start', common);
    this.sid = r.thread.id;
    live.set(this.sid, this);
  }

  async run(prompt) {
    let first = true;
    for await (const m of prompt) {
      if (this.done) return;
      if (first) { await this.open(); first = false; }
      await this.send(m);
    }
    // the input stream closed: if the reply is done we release the chat, if not we wait for it to finish (on → turn/completed)
    this.closing = true;
    if (!this.turnId) this.end();
  }

  async input(m) {
    const blocks = m.message.content;
    const items = [];
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    if (text) items.push({ type: 'text', text });
    // images: Codex reads the file from a path (saved in the chat's folder)
    for (const [i, b] of blocks.filter((x) => x.source?.data).entries()) {
      const dir = path.join(BASE, 'uploads');
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = path.join(dir, `${m.uuid}-${i}.${String(b.source.media_type).split('/')[1] ?? 'png'}`);
      fs.writeFileSync(file, Buffer.from(b.source.data, 'base64'), { mode: 0o600 });
      items.push({ type: 'localImage', path: file });
    }
    return { items, text };
  }

  async send(m) {
    const s = await ensure();
    const { items, text } = await this.input(m);
    this.hook('UserPromptSubmit', { prompt: text.slice(0, 400) });
    // a reply is being written: the message is added to this reply (as in Claude Code)
    if (this.turnId) {
      try {
        await s.call('turn/steer', { threadId: this.sid, input: items, expectedTurnId: this.turnId });
        return this.emit({ type: 'command_lifecycle', state: 'started', command_uuid: m.uuid });
      } catch {} // the reply just finished: send it as a new reply
    }
    const effort = EFFORTS.has(this.o.effort) ? { effort: this.o.effort } : {};
    const r = await s.call('turn/start', {
      threadId: this.sid, input: items, clientUserMessageId: m.uuid, ...effort,
      approvalPolicy: this.perm.approvalPolicy, sandboxPolicy: sandboxPolicy(this.perm.sandbox, this.cwd),
    });
    this.turnId = r.turn.id;
    this.emit({ type: 'command_lifecycle', state: 'started', command_uuid: m.uuid });
  }

  on(method, p) {
    switch (method) {
      case 'turn/started':
        this.turnId = p.turn?.id ?? this.turnId;
        this.last = '';
        this.failure = null;
        return this.emit({ type: 'system', subtype: 'init', model: this.o.model });
      case 'item/started': return this.started(p.item);
      case 'item/completed': return this.completed(p.item);
      case 'thread/tokenUsage/updated': {
        const k = p.tokenUsage?.last;
        if (k) this.emit({ type: 'assistant', message: { content: [], usage: { input_tokens: Math.max(0, k.inputTokens - k.cachedInputTokens), cache_read_input_tokens: k.cachedInputTokens } } });
        return;
      }
      case 'error':
        if (!p.willRetry) this.failure = p.error;
        return;
      case 'turn/completed': {
        const t = p.turn ?? {};
        this.turnId = null;
        this.closeAsks();
        const err = t.error ?? this.failure;
        const subtype = t.status === 'completed' ? 'success' : t.status === 'interrupted' ? 'interrupted' : reason(err);
        if (subtype === 'success') this.hook('Stop', { result: this.last.slice(0, 800) });
        // the plan's limit: the office waits for the reset (or another AI) and continues by itself (tasks.mjs → limit)
        const lim = subtype !== 'success' && subtype !== 'interrupted' && isLimit(err);
        this.emit({ type: 'result', subtype, queued_turn_count: 0, ...(lim ? { limit: { text: String(err?.message ?? '') } } : {}) });
        if (this.closing) this.end();
        return;
      }
    }
  }

  tool(item) {
    switch (item.type) {
      case 'commandExecution': return { name: 'Bash', input: { command: commandText(item.command), ...(item.cwd ? { cwd: item.cwd } : {}) } };
      case 'mcpToolCall': return { name: `mcp__${item.server}__${item.tool}`, input: item.arguments ?? {} };
      case 'webSearch': return { name: 'WebSearch', input: { query: item.query ?? '' } };
      case 'dynamicToolCall': return { name: item.tool, input: item.arguments ?? {} };
      default: return null;
    }
  }

  started(item) {
    if (!item) return;
    if (item.type === 'fileChange') {
      this.files.set(item.id, item.changes ?? []);
      for (const c of item.changes ?? []) this.hook('PreToolUse', { tool: 'Edit', tool_use_id: `${item.id}:${c.path}`, input: { file_path: path.resolve(this.cwd, c.path) } });
      return;
    }
    const t = this.tool(item);
    if (t) this.hook('PreToolUse', { tool: t.name, tool_use_id: item.id, input: t.input });
  }

  completed(item) {
    if (!item) return;
    if (item.type === 'agentMessage') {
      if (!item.text?.trim()) return;
      this.last = item.text.trim();
      // no message.id: the office's /goal guard counts consecutive text messages as Claude's goal loop,
      // while Codex writes several messages in one reply (notes in between, the answer at the end)
      return this.emit({ type: 'assistant', message: { content: [{ type: 'text', text: item.text }] } });
    }
    if (item.type === 'contextCompaction') return this.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: {} });
    if (item.type === 'fileChange') {
      this.files.delete(item.id);
      const failed = item.status !== 'completed';
      for (const c of item.changes ?? []) {
        const id = `${item.id}:${c.path}`;
        const input = { file_path: path.resolve(this.cwd, c.path), diff: c.diff ?? '', kind: c.kind?.type ?? 'update' };
        this.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Edit', input }] } });
        this.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed }] } });
        this.hook(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool: 'Edit', tool_use_id: id, input });
      }
      return;
    }
    const t = this.tool(item);
    if (!t) return;
    const failed = item.status === 'failed' || item.status === 'declined' || (item.type === 'commandExecution' && item.exitCode != null && item.exitCode !== 0);
    this.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: item.id, name: t.name, input: t.input }] } });
    this.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: item.id, is_error: failed }] } });
    this.hook(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool: t.name, tool_use_id: item.id, input: t.input });
  }

  // ---------- permissions and questions (Codex asks → the office's permission window) ----------
  async ask(id, tool, input, opts = {}) {
    const ac = new AbortController();
    this.asks.set(id, ac);
    const r = await this.o.canUseTool(tool, input, { ...opts, signal: ac.signal });
    const open = this.asks.delete(id);
    return open ? r : { behavior: 'deny', message: 'the reply ended' };
  }

  async request(m) {
    const s = server;
    const p = m.params ?? {};
    const id = String(m.id);
    switch (m.method) {
      case 'item/commandExecution/requestApproval': {
        const net = p.networkApprovalContext ? `Internet access: ${p.networkApprovalContext.host}` : undefined;
        const r = await this.ask(id, 'Bash', { command: commandText(p.command), ...(p.reason ? { description: p.reason } : {}) }, { toolUseID: p.itemId, decisionReason: net ?? p.reason });
        return s?.reply(m.id, { decision: r.behavior === 'allow' ? 'accept' : 'decline' });
      }
      case 'item/fileChange/requestApproval': {
        const files = (this.files.get(p.itemId) ?? []).map((c) => path.resolve(this.cwd, c.path));
        const r = await this.ask(id, 'Edit', { file_path: files.join(', ') || (p.grantRoot ?? ''), ...(p.reason ? { description: p.reason } : {}) }, { toolUseID: p.itemId, decisionReason: p.reason });
        return s?.reply(m.id, { decision: r.behavior === 'allow' ? 'accept' : 'decline' });
      }
      case 'item/permissions/requestApproval': {
        const r = await this.ask(id, 'Bash', { command: `Permission: ${JSON.stringify(p.permissions).slice(0, 300)}`, ...(p.reason ? { description: p.reason } : {}) }, { toolUseID: p.itemId, decisionReason: p.reason, mustAsk: true });
        return s?.reply(m.id, r.behavior === 'allow' ? { permissions: p.permissions, scope: 'turn' } : { permissions: {} });
      }
      case 'item/tool/requestUserInput': {
        const qs = p.questions ?? [];
        const questions = qs.map((x) => ({ question: x.question, header: x.header ?? '', multiSelect: false, options: (x.options ?? []).map((v) => ({ label: v.label, description: v.description ?? '' })) }));
        const r = await this.ask(id, 'AskUserQuestion', { questions }, {});
        const answers = {};
        if (r.behavior === 'allow') for (const [i, x] of qs.entries()) answers[x.id] = { answers: [String(r.updatedInput?.answers?.[questions[i].question] ?? '')] };
        return s?.reply(m.id, { answers });
      }
      case 'mcpServer/elicitation/request':
        // the office's own tools (assign_task, ask_teammate) run without asking in Claude too; we have no other MCP server
        return s?.reply(m.id, p.serverName === 'office' ? { action: 'accept', content: {} } : { action: 'decline', content: null });
      default:
        return s?.fail(m.id, `the office doesn't recognize this request: ${m.method}`);
    }
  }

  // ---------- control ----------
  async interrupt() {
    if (this.sid && this.turnId && server) await server.call('turn/interrupt', { threadId: this.sid, turnId: this.turnId });
    return { cancelled: [] }; // Codex doesn't take back a message added to the reply
  }
  async stopTask() {}
  async applyFlagSettings() {}
  close() {
    if (this.sid && this.turnId && server) server.call('turn/interrupt', { threadId: this.sid, turnId: this.turnId }).catch(() => {});
    this.end();
  }
}

// the chat's messages (for going back): the user message's uuid is passed as clientUserMessageId in turn/start
async function turnsOf(threadId) {
  const s = await ensure();
  const r = await s.call('thread/read', { threadId, includeTurns: true });
  return r.thread?.turns ?? [];
}
const uuidOf = (item) => (item.type === 'userMessage' ? item.clientId ?? item.id : item.id);
async function turnOf(threadId, uuid) {
  if (!uuid) return null;
  for (const t of await turnsOf(threadId)) if ((t.items ?? []).some((x) => uuidOf(x) === uuid)) return t.id;
  return null;
}

async function openUrl(url) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  return new Promise((resolve) => execFile(cmd, args, (e) => resolve(!e)));
}

export const codex = {
  id: 'codex',
  label: 'ChatGPT',
  caps: { fast: false, rewindFiles: false, suggestions: false },
  query: (x) => new Query(x),
  async sessionMessages(threadId) {
    const out = [];
    for (const t of await turnsOf(threadId)) {
      for (const x of t.items ?? []) {
        if (x.type === 'userMessage') out.push({ type: 'user', uuid: uuidOf(x), parent_tool_use_id: null, message: { content: textOf(x.content) } });
        else if (x.type === 'agentMessage') out.push({ type: 'assistant', uuid: x.id, parent_tool_use_id: null, message: { content: x.text ?? '' } });
      }
    }
    return out;
  },
  async rewindFiles() { return { canRewind: false, error: 'Files can\'t be rewound in ChatGPT chats (only the chat)' }; },

  // ---------- connecting, account, models (panel and Map) ----------
  installed,
  update,
  async connect() { await install(); await ensure(); return this.models(); },
  stop() { const s = server; server = null; s?.child.kill(); },
  account,
  // "Sign in to ChatGPT": the sign-in page opens in the browser, only you type the password; Codex receives the answer itself
  async login() {
    await install();
    const s = await ensure();
    const r = await s.call('account/login/start', { type: 'chatgpt' });
    login = { id: r.loginId, url: r.authUrl, done: false, error: null };
    accountCache = null;
    return { opened: await openUrl(r.authUrl), url: r.authUrl };
  },
  loginState: () => (login ? { done: login.done, error: login.error } : null),
  // plan limits: Codex reads them from the ChatGPT account itself, no message is sent
  async usage() {
    if (!installed()) return { windows: [], note: 'ChatGPT is not connected' };
    const a = await account();
    if (!a) return { windows: [], note: 'Not signed in to ChatGPT' };
    const s = await ensure();
    const r = await s.call('account/rateLimits/read', { excludeResetCreditDetails: true });
    const rl = r.rateLimits ?? {};
    const label = (mins) => (mins === 300 ? '5 hours' : mins === 10080 ? 'Week' : !mins ? 'Limit' : mins % 1440 === 0 ? `${mins / 1440} days` : `${Math.round(mins / 60)} hours`);
    const win = (w) => (w && typeof w.usedPercent === 'number'
      ? [{ label: label(w.windowDurationMins), used: w.usedPercent, resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null }] : []);
    return { plan: rl.planType ?? a.plan, windows: [...win(rl.primary), ...win(rl.secondary)] };
  },
  async models() {
    if (!installed()) return [];
    if (modelsCache) return modelsCache;
    const s = await ensure();
    const out = [];
    let cursor = null;
    do {
      const r = await s.call('model/list', { limit: 50, includeHidden: false, ...(cursor ? { cursor } : {}) });
      out.push(...(r.data ?? []).filter((m) => !m.hidden));
      cursor = r.nextCursor;
    } while (cursor);
    const list = out.map((m) => ({ id: `${PREFIX}${m.id}`, name: m.displayName ?? m.id, images: (m.inputModalities ?? ['text', 'image']).includes('image') }));
    if (list.length && s === server) modelsCache = list;
    return list;
  },
};
