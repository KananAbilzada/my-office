// Gemini: Google-un rəsmi Antigravity CLI-ı (agy), Agent Client Protocol (ACP) ilə — https://antigravity.google/docs/cli/acp
//
// Claude-da ofis Claude Code-u, ChatGPT-də Codex-i işlətdiyi kimi, burada Google-un öz agy-sini işlədir. Siz Google
// hesabınızla daxil olursunuz ("Continue with Google"), xərc Google AI planınızın (Free, Pro, Ultra) limitindən çıxır.
// Google bunu icazəli sayır: dəyişdirilməmiş agy-ni ACP ilə başqa proqramdan işlətmək (antigravity.google/docs/faq).
//
// - Quraşdırma yalnız istifadəçi istəyəndə olur (install()): Google-un öz serverindən, SHA-512 yoxlanılır,
//   .runtime/gemini/bin/agy-yə qoyulur (shell faylları və PATH-a toxunulmur).
// - Giriş agy-nin özündədir (macOS Keychain, ~/.gemini): bu kompüterdə agy işlədən hər proqram eyni hesabı görür.
// - Kompüterin mühit dəyişənləri (API açarları) ötürülmür, yalnız adi olanlar (PATH, HOME...).
// - Hadisələri Claude Agent SDK formasına çevirir ki, tasks.mjs hər AI ilə eyni kodla işləsin.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { HOST, PORT, RUNTIME } from '../lib.mjs';
import { registerTools, unregisterTools } from './officemcp.mjs';

export const PREFIX = 'gemini/'; // model id-si: "gemini/gemini-4-neon"
const BASE = path.join(RUNTIME, 'gemini');
const CHATS = path.join(BASE, 'chats');
// MY_OFFICE_AGY_BIN: yoxlama üçün (giriş olmadan ofisin bu hissəsini sınamaq)
const BIN = process.env.MY_OFFICE_AGY_BIN || path.join(BASE, 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy');
const MANIFESTS = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';

const baseEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => /^(HOME|PATH|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_.*|TERM)$/.test(k)));
const plainError = (message) => Object.assign(new Error(message), { plain: true });
const run = (args, timeout = 30_000) => new Promise((resolve) => execFile(BIN, args, { env: baseEnv(), timeout },
  (e, out, err) => resolve({ code: e ? (e.code ?? 1) : 0, out: String(out ?? ''), err: String(err ?? '') })));

// ---------- quraşdırma (Google-un install.sh-inin etdiyi kimi, amma shell ayarlarına toxunmadan) ----------
const installed = () => fs.existsSync(BIN);
let installing = null;
function platform() {
  const arch = { x64: 'amd64', arm64: 'arm64' }[process.arch];
  if (!arch || !['darwin', 'linux'].includes(process.platform)) throw plainError('Gemini (Antigravity CLI) hələ yalnız macOS və Linux-da qoşulur');
  return `${process.platform}_${arch}`;
}
function install() {
  if (installed()) return Promise.resolve();
  return (installing ??= (async () => {
    const manifest = await (await fetch(`${MANIFESTS}/${platform()}.json`)).json();
    if (!manifest?.url || !manifest?.sha512) throw new Error('Antigravity CLI-ın buraxılış məlumatı oxunmadı');
    const res = await fetch(manifest.url);
    if (!res.ok) throw new Error(`Antigravity CLI yüklənmədi (HTTP ${res.status})`);
    const data = Buffer.from(await res.arrayBuffer());
    if (crypto.createHash('sha512').update(data).digest('hex') !== manifest.sha512) throw new Error('Yüklənən faylın SHA-512-si uyğun gəlmir: quraşdırma dayandırıldı');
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
      fs.renameSync(file, BIN);
      fs.chmodSync(BIN, 0o755);
    } finally { fs.rmSync(dl, { recursive: true, force: true }); }
  })().finally(() => { installing = null; }));
}

// ---------- agy acp (bir proses, bütün söhbətlər) ----------
let server = null;   // { child, call(method, params), notify(method, params), reply, ready }
let starting = null;
const live = new Map(); // sessiya id → Query

function ensure() {
  if (server?.ready) return Promise.resolve(server);
  return (starting ??= (async () => {
    if (!installed()) throw plainError('Gemini qoşulmayıb: ofisin ayarlarında “AI hesabları” → “Gemini-yə daxil ol”');
    fs.mkdirSync(BASE, { recursive: true, mode: 0o700 });
    const child = spawn(BIN, ['acp', '--disable-telemetry'], { cwd: BASE, stdio: ['pipe', 'pipe', 'pipe'], env: baseEnv() });
    const pending = new Map();
    let next = 0, dead = false;
    const write = (m) => { if (!dead) child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`); };
    const me = {
      child, ready: false,
      call: (method, params = {}) => new Promise((resolve, reject) => {
        if (dead) return reject(new Error('Gemini bağlandı'));
        const id = ++next;
        pending.set(id, { resolve, reject, method });
        write({ id, method, params });
      }),
      notify: (method, params = {}) => write({ method, params }),
      reply: (id, result) => write({ id, result }),
      fail: (id, message) => write({ id, error: { code: -32603, message } }),
    };
    child.stdin.on('error', () => {});
    child.stderr.on('data', () => {}); // agy öz jurnalını stderr-ə yazır
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let m;
      try { m = JSON.parse(line); } catch { return; }
      if (m.id != null && !m.method) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(Object.assign(new Error(m.error.message ?? `${p.method} alınmadı`), { code: m.error.code, data: m.error.data }));
        else p.resolve(m.result);
      } else if (m.method && m.id != null) {
        const q = live.get(m.params?.sessionId);
        if (!q) {
          // söhbət artıq bağlıdır: icazə verilmir
          if (m.method === 'session/request_permission') me.reply(m.id, { outcome: { outcome: 'cancelled' } });
          else me.fail(m.id, 'söhbət bağlıdır');
        } else q.request(m).catch((e) => me.fail(m.id, e.message));
      } else if (m.method === 'session/update') live.get(m.params?.sessionId)?.update(m.params.update ?? {});
    });
    const gone = () => {
      if (dead) return;
      dead = true;
      for (const p of pending.values()) p.reject(new Error('Gemini bağlandı'));
      pending.clear();
      if (server === me) server = null;
      for (const q of [...live.values()]) q.lost('Gemini (Antigravity CLI) bağlandı');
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

// ---------- hesab ----------
// "agy login --status" hesabı deyir (agy-nin öz yerli girişi); planı sessiya açılanda agy özü bildirir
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
  const email = r.code === 0 ? (/Signed in as (\S+)/.exec(r.out + r.err)?.[1] ?? 'daxil olunub') : null;
  const t = readTier();
  const value = email ? { email, plan: t?.email === email ? t.plan : null } : null;
  accountCache = { t: Date.now(), value };
  return value;
}

let login = null; // { child, url, done, error }
async function startLogin() {
  await install();
  login?.child?.kill();
  // agy giriş səhifəsini brauzerdə özü açır, cavabı localhost-da özü qəbul edir: parolu yalnız siz yazırsınız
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
  child.on('exit', (code) => { Object.assign(me, { done: true, error: code === 0 ? null : 'giriş alınmadı və ya vaxtı bitdi' }); accountCache = null; });
  for (let i = 0; i < 20 && !me.url && !me.done; i++) await new Promise((r) => setTimeout(r, 250));
  return { opened: true, url: me.url };
}

// ---------- modellər ----------
// agy hər modeli düşünmə səviyyəsi ilə ayrıca verir (gemini-4-neon-high...): siyahıda əsas model, səviyyə ofisin "effort"-undan
let modelsCache = null; // { t, list }
async function models() {
  if (!installed()) return [];
  if (modelsCache && Date.now() - modelsCache.t < 10 * 60_000) return modelsCache.list;
  const r = await run(['models'], 60_000);
  if (r.code !== 0) return [];
  const seen = new Map();
  for (const line of r.out.split('\n')) {
    const [id, name] = line.split('\t');
    if (!id || !name || !/^gemini-/.test(id) || /orchestrator/.test(id)) continue; // Claude/GPT agy-də də var, amma onlar öz hesabı ilə qoşulur
    const base = id.replace(/-(low|medium|high|xhigh)$/, '');
    if (!seen.has(base)) seen.set(base, name.replace(/\s*\([^)]*\)\s*$/, ''));
  }
  const list = [...seen].map(([id, name]) => ({ id: `${PREFIX}${id}`, name, images: true }));
  modelsCache = { t: Date.now(), list };
  return list;
}

// ---------- ofisin icazə rejimi → agy ----------
const MODES = { acceptEdits: 'accept-edits', auto: 'auto', plan: 'plan' };
const LEVEL = { low: 'low', medium: 'medium', high: 'high', xhigh: 'xhigh', max: 'xhigh' };
const modelId = (m) => (String(m ?? '').startsWith(PREFIX) ? m.slice(PREFIX.length) : null);

function reason(e) {
  const text = String(e?.message ?? e ?? 'naməlum xəta');
  if (/quota|RESOURCE_EXHAUSTED|rate.?limit|\b429\b/i.test(text)) return 'Google AI planınızın Gemini limiti doldu: bir az sonra yenə yazın və ya başqa AI seçin';
  if (e?.code === -32000 || /auth|unauthenticated|\b401\b|sign.?in/i.test(text)) return 'Gemini girişi keçərsizdir: ofisin ayarlarında “AI hesabları” → Gemini-yə yenidən daxil olun';
  return text.slice(0, 300);
}

// alət adları ofisin tanıdığı adlara (nə dəyişdi kartı, fəaliyyət lenti, icazə pəncərəsi)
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

// ---------- söhbətin mesajları (geri qayıtmaq üçün): agy mesaj id-si vermir, ofis özü yazır ----------
const chatFile = (sid) => path.join(CHATS, `${String(sid).replace(/[^\w-]/g, '')}.jsonl`);
function remember(sid, entry) {
  try { fs.mkdirSync(CHATS, { recursive: true, mode: 0o700 }); fs.appendFileSync(chatFile(sid), `${JSON.stringify(entry)}\n`, { mode: 0o600 }); } catch {}
}
function transcript(sid) {
  try { return fs.readFileSync(chatFile(sid), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

// ---------- bir söhbətin axını (Claude Agent SDK-nın Query obyekti kimi) ----------
class Query {
  constructor({ prompt, options }) {
    Object.assign(this, { o: options, cwd: options.cwd, sid: null, out: [], wake: null, done: false, error: null });
    this.busy = false;            // cavab yazılır
    this.queue = [];              // cavab bitənə qədər gözləyən mesajlar (agy cavaba mesaj qoşmur)
    this.text = null;             // { id, parts } — yazılmaqda olan mətn
    this.last = '';
    this.tools = new Map();       // toolCallId → { started, before }
    this.asks = new Map();        // sorğu id → AbortController
    this.carry = null;            // geri qayıdılıb: köhnə söhbətin həmin yerə qədərki mətni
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
    if (!(await account())) throw plainError('Gemini-yə daxil olunmayıb: ofisin ayarlarında (🕸 Xəritə → Siz → Redaktə) “AI hesabları” → “Gemini-yə daxil ol”.');
    this.boss = typeof o.systemPrompt === 'string'; // ofisin Rəhbəri: fayl və əmr işi yoxdur, yalnız ofis aləti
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
      // geri qayıtmaq: agy sessiyanı ortadan bölmür. Yeni sessiya açılır, həmin yerə qədərki söhbət mətn kimi verilir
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
    // giriş axını bağlandı: cavab bitibsə söhbəti buraxırıq, bitməyibsə sonunu gözləyirik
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
    let subtype;
    try {
      const r = await s.call('session/prompt', { sessionId: this.sid, prompt });
      subtype = r?.stopReason === 'cancelled' ? 'interrupted'
        : r?.stopReason === 'max_tokens' ? 'cavab modelin limitinə çatıb yarımçıq qaldı'
          : r?.stopReason === 'refusal' ? 'Gemini bu sorğuya cavab verməkdən imtina etdi' : 'success';
    } catch (e) {
      if (this.done) return;
      subtype = reason(e);
    }
    this.flush();
    this.busy = false;
    this.closeAsks();
    if (subtype === 'success') this.hook('Stop', { result: this.last.slice(0, 800) });
    this.emit({ type: 'result', subtype, queued_turn_count: this.queue.length });
    if (this.queue.length) return this.send(this.queue.shift());
    if (this.closing) this.end();
  }

  // yazılan mətn parça-parça gəlir: başqa hadisə gələndə və ya cavab bitəndə bir mesaj kimi verilir
  // (message.id verilmir: ofisin /goal qoruyucusu ardıcıl mətn mesajlarını Claude-un goal dövrəsi kimi sayır)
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
        // söhbətin modeldə tutduğu yer (kontekst sayğacı üçün)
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
      // fayl dəyişməmişdən əvvəlki məzmun (nə dəyişdi kartı üçün)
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

  // ---------- icazə (agy soruşur → ofisin icazə pəncərəsi) ----------
  async request(m) {
    const s = server;
    if (m.method !== 'session/request_permission') return s?.fail(m.id, `ofis bu sorğunu tanımır: ${m.method}`);
    const p = m.params ?? {};
    const options = p.options ?? [];
    const pick = (kinds) => options.find((x) => kinds.includes(x.kind))?.optionId;
    const answer = (allow) => {
      const optionId = allow ? pick(['allow_once', 'allow_always']) : pick(['reject_once', 'reject_always']);
      return s?.reply(m.id, optionId ? { outcome: { outcome: 'selected', optionId } } : { outcome: { outcome: 'cancelled' } });
    };
    const tc = p.toolCall ?? {};
    const tool = toolOf({ ...tc, rawInput: tc.rawInput ?? tc.args });
    // ofisin öz alətləri (assign_task, ask_teammate) Claude-da da soruşulmadan işləyir
    if (tool.office) return answer(true);
    if (this.boss) return answer(false); // Rəhbər faylla və əmrlə işləmir
    this.flush();
    const id = String(m.id);
    const ac = new AbortController();
    this.asks.set(id, ac);
    const r = await this.o.canUseTool(tool.name, tool.input, { toolUseID: tc.toolCallId, signal: ac.signal });
    if (!this.asks.delete(id)) return s?.reply(m.id, { outcome: { outcome: 'cancelled' } });
    return answer(r.behavior === 'allow');
  }

  // ---------- idarə ----------
  async interrupt() {
    if (this.sid && this.busy && server) server.notify('session/cancel', { sessionId: this.sid });
    const cancelled = this.queue.map((m) => m.uuid);
    this.queue = [];
    return { cancelled };
  }
  async stopTask() {}
  async applyFlagSettings() {}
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
  async rewindFiles() { return { canRewind: false, error: 'Gemini söhbətlərində fayllar geri qaytarılmır (yalnız söhbət)' }; },

  // ---------- qoşulma, hesab, modellər (panel və Xəritə) ----------
  installed,
  async connect() { await install(); return models(); },
  stop() { const s = server; server = null; s?.child.kill(); login?.child?.kill(); },
  account,
  login: startLogin,
  loginState: () => (login ? { done: login.done, error: login.error } : null),
  models,
};
