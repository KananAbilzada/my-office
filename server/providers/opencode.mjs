// OpenCode (https://opencode.ai): Claude-dan başqa modellər üçün mühərrik — pulsuz modellər, ChatGPT, Gemini, Ollama...
//
// Ofis öz OpenCode serverini işə salır (.runtime/opencode, yalnız 127.0.0.1, parol ilə) və hadisələrini
// Claude Agent SDK formasına çevirir ki, tasks.mjs hər iki provayderlə eyni kodla işləsin.
//
// - Quraşdırma yalnız istifadəçi istəyəndə olur (install()), versiya sabitdir: API hələ dəyişə bilər.
// - Şəxsi ~/.claude faylları (CLAUDE.md, skill-lər) OpenCode-a göstərilmir: yoxsa başqa şirkətin modelinə gedərdi.
// - OpenCode-a kompüterin mühit dəyişənləri (API açarları) də ötürülmür, yalnız adi olanlar (PATH, HOME...).
// - Öz ayarları və bazası .runtime/opencode-dadır: terminaldakı OpenCode-a (varsa) toxunmur.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { z } from 'zod';
import { HOST, PORT, RUNTIME } from '../lib.mjs';

const VERSION = '2.5.1';
const BASE = path.join(RUNTIME, 'opencode');
const BIN = path.join(BASE, 'app', 'node_modules', '.bin', 'opencode');
const CONFIG = path.join(BASE, 'config', 'opencode');
const SERVER_FILE = path.join(BASE, 'server.json');
const MCP_KEY = crypto.randomBytes(24).toString('hex'); // ofis alətlərini yalnız bizim OpenCode çağıra bilsin

const baseEnv = () => Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => /^(HOME|PATH|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_.*|TERM)$/.test(k)));

// ---------- quraşdırma ----------
const installed = () => fs.existsSync(BIN);
let installing = null;
function install() {
  if (installed()) return Promise.resolve();
  return (installing ??= new Promise((resolve, reject) => {
    const dir = path.join(BASE, 'app');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"my-office-opencode","private":true}\n');
    execFile(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', `@opencode/cli@${VERSION}`, '--save-exact', '--no-audit', '--no-fund'],
      { cwd: dir, timeout: 10 * 60_000 }, (e, _out, err) => {
        if (e || !installed()) reject(new Error(`OpenCode quraşdırılmadı: ${String(err || e?.message || '').trim().slice(-300)}`));
        else resolve();
      });
  }).finally(() => { installing = null; }));
}

// ---------- server ----------
let server = null; // { child, port, auth, ready }
let starting = null;

async function api(method, p, body) {
  const s = server;
  if (!s) throw new Error('OpenCode işləmir');
  const r = await fetch(`http://${HOST}:${s.port}${p}`, {
    method, headers: { authorization: s.auth, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  if (!r.ok) {
    let msg = text;
    try { msg = JSON.parse(text).message ?? text; } catch {}
    throw new Error(`OpenCode ${r.status}: ${String(msg).slice(0, 300)}`);
  }
  return text ? JSON.parse(text) : null;
}

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().once('error', reject).listen(0, HOST, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function writeConfig() {
  fs.rmSync(path.join(CONFIG, 'agents'), { recursive: true, force: true }); // köhnə təlimat faylları
  fs.mkdirSync(path.join(CONFIG, 'agents'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(CONFIG, 'opencode.json'), JSON.stringify({
    $schema: 'https://opencode.ai/config.json',
    update: 'disable',
    share: 'disabled',
    mcp: { servers: { office: { type: 'remote', url: `http://${HOST}:${PORT}/mcp/opencode`, oauth: false, codemode: false, headers: { 'x-office-mcp': MCP_KEY } } } },
  }, null, 2), { mode: 0o600 });
}

// ofis qəfil bağlanıbsa (SIGKILL), köhnə OpenCode serveri yetim qala bilər: yalnız öz serverimizi bağlayırıq
function killOrphan() {
  try {
    const { pid } = JSON.parse(fs.readFileSync(SERVER_FILE, 'utf8'));
    execFile('ps', ['-o', 'command=', '-p', String(pid)], (e, out) => { if (!e && out.includes(path.join(BASE, 'app'))) try { process.kill(pid); } catch {} });
  } catch {}
}

function ensure() {
  if (server?.ready) return Promise.resolve();
  return (starting ??= (async () => {
    if (!installed()) throw new Error('OpenCode quraşdırılmayıb: paneldə model siyahısından “Pulsuz AI qoş” seçin');
    killOrphan();
    writeConfig();
    const port = await freePort();
    const password = crypto.randomBytes(24).toString('hex');
    const xdg = Object.fromEntries(['config', 'data', 'cache', 'state'].map((k) => [`XDG_${k.toUpperCase()}_HOME`, path.join(BASE, k)]));
    const child = spawn(BIN, ['serve', '--hostname', HOST, '--port', String(port)], {
      cwd: BASE, stdio: 'ignore',
      env: { ...baseEnv(), ...xdg, OPENCODE_PASSWORD: password, OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_CLAUDE_CODE_PROMPT: '1' },
    });
    const me = { child, port, auth: `Basic ${Buffer.from(`opencode:${password}`).toString('base64')}`, authAt: opencode.authProviders().join() };
    let dead = false;
    child.on('error', () => { dead = true; });
    child.on('exit', () => { dead = true; if (server === me) { server = null; lost('OpenCode bağlandı'); } });
    fs.writeFileSync(SERVER_FILE, JSON.stringify({ pid: child.pid, port }), { mode: 0o600 });
    server = me;
    for (let i = 0; ; i++) {
      if (dead) { server = null; throw new Error('OpenCode işə düşmədi'); }
      try { await api('GET', '/api/info'); break; } catch (e) { if (i > 100) { child.kill(); server = null; throw e; } }
      await new Promise((r) => setTimeout(r, 200));
    }
    await listen(me);
    me.ready = true;
  })().finally(() => { starting = null; }));
}
process.on('exit', () => { try { server?.child.kill(); } catch {} });

// ---------- hadisələr ----------
const live = new Map(); // OpenCode sessiya id-si → Query
const lost = (why) => { for (const q of [...live.values()]) q.lost(why); };

async function listen(me) {
  const r = await fetch(`http://${HOST}:${me.port}/api/event`, { headers: { authorization: me.auth } });
  if (!r.ok) throw new Error(`OpenCode hadisə axını açılmadı (${r.status})`);
  (async () => {
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      for (let i; (i = buf.indexOf('\n\n')) >= 0;) {
        const data = buf.slice(0, i).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('');
        buf = buf.slice(i + 2);
        if (!data) continue;
        try {
          const e = JSON.parse(data);
          const p = e.data ?? e.properties ?? {};
          live.get(p.sessionID ?? p.form?.sessionID)?.on(e.type, p);
        } catch (err) { console.error('✖ OpenCode hadisəsi:', err.message); }
      }
    }
  })().catch(() => {}).finally(() => {
    if (server !== me) return;
    // axın kəsildi: cavabların sonunu görməyəcəyik, ona görə serveri təzədən açırıq
    try { me.child.kill(); } catch {}
  });
}

// ---------- alətlər: OpenCode adları → ofisin tanıdığı adlar ----------
const TOOLS = { write: 'Write', edit: 'Edit', shell: 'Bash', read: 'Read', glob: 'Glob', grep: 'Grep', webfetch: 'WebFetch', websearch: 'WebSearch', question: 'AskUserQuestion' };
const toolName = (n) => TOOLS[n] ?? (n?.startsWith('office_') ? `mcp__office__${n.slice(7)}` : n ?? 'tool');
function toolInput(name, input = {}, cwd) {
  const file = typeof input.path === 'string' ? path.resolve(cwd, input.path) : undefined;
  if (name === 'write') return { file_path: file, content: input.content ?? '' };
  if (name === 'edit') return { file_path: file, old_string: input.oldString ?? '', new_string: input.newString ?? '', replace_all: !!input.replaceAll };
  if (name === 'read') return { file_path: file };
  return input;
}

// ofisə gedən hadisədə alətin yalnız qısa təsviri olur (hook.mjs-dəki kimi), faylın məzmunu yox
const slim = (input) => Object.fromEntries(['file_path', 'path', 'pattern', 'url', 'description', 'command']
  .filter((k) => typeof input[k] === 'string').map((k) => [k, input[k].slice(0, 160)]));

// ofisin icazə rejimi → sessiyanın qaydaları (sonuncu uyğun gələn qayda işləyir)
function permissionsFor(mode, { boss, tools }) {
  const rule = (action, effect) => ({ action, resource: '*', effect });
  if (boss) return [rule('*', 'deny'), ...tools.map((t) => rule(`office_${t}`, 'allow'))];
  const edit = mode === 'plan' ? 'deny' : mode === 'acceptEdits' || mode === 'auto' ? 'allow' : 'ask';
  return [
    rule('external_directory', 'ask'), rule('edit', edit), rule('shell', mode === 'plan' ? 'deny' : 'ask'), rule('webfetch', 'ask'),
    rule('subagent', 'deny'), // köməkçi agentlər hələ dəstəklənmir: onların icazə sorğusu ofisə çatmır
    ...['assign_task', 'ask_teammate'].map((t) => rule(`office_${t}`, tools.includes(t) ? 'allow' : 'deny')),
  ];
}

const reason = (e) => {
  const text = String(e?.message ?? e?.type ?? 'naməlum xəta');
  if (/free usage limit|free messages/i.test(text)) return 'bu pulsuz modelin limiti hələlik doldu: başqa model seçin və ya bir az sonra yenə yazın';
  return text.slice(0, 300);
};
const splitModel = (m) => { const i = m.indexOf('/'); return { providerID: m.slice(0, i), id: m.slice(i + 1) }; };
const messagesOf = async (id) => {
  const out = [];
  let cursor;
  do {
    const r = await api('GET', `/api/session/${id}/message?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : '&order=asc'}`);
    out.push(...r.data);
    cursor = r.data.length ? r.cursor?.next : null;
  } while (cursor);
  return out;
};
const uuidOf = (m) => m.metadata?.uuid ?? m.id;

// ---------- bir söhbətin axını (Claude Agent SDK-nın Query obyekti kimi) ----------
class Query {
  constructor({ prompt, options }) {
    Object.assign(this, { o: options, cwd: options.cwd, sid: null, out: [], wake: null, done: false, error: null });
    this.tools = new Map();  // alət çağırışı id → { name, input, previous }
    this.inbox = new Map();  // göndərilən mesaj id → uuid (hələ oxunmayıb)
    this.asks = new Map();   // icazə/sual id → AbortController
    this.last = '';
    this.run(prompt).catch((e) => { this.error = e; this.end(); });
  }

  emit(m) { this.out.push({ session_id: this.sid, parent_tool_use_id: null, ...m }); this.wake?.(); }
  hook(hook, { input, ...extra }) { this.o.onHook?.({ hook, ...(input ? { input: slim(input) } : {}), session_id: this.sid, permission_mode: this.o.permissionMode, ...extra }); }
  end() { this.done = true; if (this.sid && live.get(this.sid) === this) live.delete(this.sid); this.closeAsks(); this.wake?.(); }
  closeAsks() { for (const a of this.asks.values()) a.abort(); this.asks.clear(); }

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
    await ensure();
    const tools = (o.officeTools ?? []).map((t) => t.name);
    const boss = typeof o.systemPrompt === 'string'; // ofisin Rəhbəri: yalnız öz aləti, fayl və əmr yoxdur
    // OpenCode-un pulsuz modelləri yalnız onun adi kod agenti üçündür: Rəhbərin sorğusunu hər dəfə rədd edir
    if (boss && o.model.startsWith('opencode/')) throw Object.assign(new Error('Pulsuz modellər Rəhbərdə işləmir. Rəhbər üçün Claude seçin və ya tapşırığı birbaşa işçiyə yazın.'), { plain: true });
    const agent = await writeAgent(o.agentName, boss ? o.systemPrompt : o.instructions, o.officeTools, boss, this.cwd);
    const model = splitModel(o.model);
    const permissions = permissionsFor(o.permissionMode, { boss, tools });
    if (o.resume && o.forkSession) {
      const all = await messagesOf(o.resume);
      const at = all.findIndex((m) => uuidOf(m) === o.resumeSessionAt || m.id === o.resumeSessionAt);
      const before = all.slice(at + 1).find((m) => m.type === 'user')?.id;
      this.sid = (await api('POST', `/api/session/${o.resume}/fork`, before ? { before } : {})).data.id;
    } else if (o.resume) this.sid = o.resume;
    else this.sid = (await api('POST', '/api/session', { title: o.agentName, agent, model, permissions, location: { directory: this.cwd } })).data.id;
    if (o.resume) {
      await api('PATCH', `/api/session/${this.sid}`, { permissions });
      await api('POST', `/api/session/${this.sid}/agent`, { agent });
      await api('POST', `/api/session/${this.sid}/model`, { model });
    }
    await api('PUT', `/api/session/${this.sid}/environment`, { variables: baseEnv() });
    live.set(this.sid, this);
  }

  async run(prompt) {
    let first = true;
    for await (const m of prompt) {
      if (this.done) return;
      if (first) { await this.open(); first = false; }
      await this.send(m);
    }
    this.end();
  }

  async send(m) {
    const blocks = m.message.content;
    const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    const files = blocks.filter((b) => b.source?.data).map((b, i) => ({
      uri: `data:${b.source.media_type};base64,${b.source.data}`, name: b.title ?? `image-${i + 1}.${b.source.media_type.split('/')[1]}`,
    }));
    const { data } = await api('POST', `/api/session/${this.sid}/prompt`, { text, ...(files.length ? { files } : {}), delivery: 'steer', metadata: { uuid: m.uuid } });
    if (this.read?.delete(data.id)) this.emit({ type: 'command_lifecycle', state: 'started', command_uuid: m.uuid });
    else this.inbox.set(data.id, m.uuid);
    this.hook('UserPromptSubmit', { prompt: text.slice(0, 400) });
  }

  on(type, p) {
    switch (type) {
      case 'session.execution.started':
        this.last = '';
        return this.emit({ type: 'system', subtype: 'init', model: this.o.model });
      case 'session.inbox.delivered': {
        const uuid = this.inbox.get(p.inboxID);
        if (!uuid) { (this.read ??= new Set()).add(p.inboxID); return; } // hadisə cavabdan tez gəldi
        this.inbox.delete(p.inboxID);
        return this.emit({ type: 'command_lifecycle', state: 'started', command_uuid: uuid });
      }
      case 'session.text.ended':
        if (!p.text?.trim()) return;
        this.last = p.text.trim();
        return this.emit({ type: 'assistant', message: { content: [{ type: 'text', text: p.text }] } });
      case 'session.tool.input.started':
        return void this.tools.set(p.id, { name: p.name });
      case 'session.tool.called': {
        const t = this.tools.get(p.id) ?? { name: 'tool' };
        t.input = toolInput(t.name, p.input, this.cwd);
        // fayl indi yazılacaq: köhnə məzmunu "nə dəyişdi" kartı üçün götürürük
        if (t.name === 'write') { try { t.previous = fs.readFileSync(t.input.file_path, 'utf8'); } catch { t.previous = null; } }
        this.tools.set(p.id, t);
        return this.hook('PreToolUse', { tool: toolName(t.name), tool_use_id: p.id, input: t.input });
      }
      case 'session.tool.success':
      case 'session.tool.failed': {
        const t = this.tools.get(p.id);
        if (!t) return;
        this.tools.delete(p.id);
        const failed = type.endsWith('failed');
        const said = (p.content ?? []).filter((x) => x.type === 'text').map((x) => x.text).join('\n');
        const previous = /^Created /.test(said) ? null : t.previous;
        this.emit({ type: 'assistant', message: { content: [{ type: 'tool_use', id: p.id, name: toolName(t.name), input: { ...t.input, ...(t.name === 'write' ? { previous } : {}) } }] } });
        this.emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: p.id, is_error: failed }] } });
        return this.hook(failed ? 'PostToolUseFailure' : 'PostToolUse', { tool: toolName(t.name), tool_use_id: p.id, input: t.input, ...(failed ? { error: p.error?.message } : {}) });
      }
      case 'session.step.ended': {
        const k = p.tokens;
        if (k) this.emit({ type: 'assistant', message: { content: [], usage: { input_tokens: k.input, cache_read_input_tokens: k.cache?.read, cache_creation_input_tokens: k.cache?.write } } });
        return;
      }
      case 'session.compaction.ended':
        return this.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: {} });
      case 'permission.asked': return void this.permission(p);
      case 'form.created': return void this.question(p.form ?? p);
      case 'permission.replied': return this.closeAsk(p.requestID ?? p.id);
      case 'form.replied': case 'form.cancelled': return this.closeAsk(p.formID ?? p.id ?? p.form?.id);
      case 'session.execution.succeeded': return this.result('success');
      case 'session.execution.interrupted': return this.result('interrupted');
      case 'session.execution.failed': return this.result(reason(p.error));
    }
  }

  result(subtype) {
    this.closeAsks();
    this.tools.clear();
    if (subtype === 'success') this.hook('Stop', { result: this.last.slice(0, 800) });
    this.emit({ type: 'result', subtype, queued_turn_count: 0 });
  }
  lost(why) { this.error = new Error(why); this.end(); }

  // ---------- icazə və suallar ----------
  closeAsk(id) { this.asks.get(id)?.abort(); this.asks.delete(id); }
  async ask(id, tool, input, opts) {
    const ac = new AbortController();
    this.asks.set(id, ac);
    const r = await this.o.canUseTool(tool, input, { ...opts, signal: ac.signal });
    const open = this.asks.delete(id); // bağlanıbsa, cavab artıq lazım deyil
    return open ? r : null;
  }
  async permission(p) {
    const t = this.tools.get(p.source?.id);
    const tool = t ? toolName(t.name) : toolName(p.action);
    const input = t?.input ?? { ...(p.action === 'shell' ? { command: p.resources?.join(' ; ') } : { file_path: p.resources?.join(', ') }) };
    const outside = p.action === 'external_directory' ? `Layihədən kənar qovluq: ${p.resources?.join(', ')}` : undefined;
    const r = await this.ask(p.id, tool, input, { toolUseID: p.source?.id, decisionReason: outside });
    if (!r) return;
    const ok = r.behavior === 'allow';
    await api('POST', `/api/session/${p.sessionID}/permission/${p.id}/reply`, { decision: ok ? 'once' : 'reject', ...(ok ? {} : { message: r.message }) })
      .catch((e) => console.error('✖ OpenCode icazə cavabı:', e.message));
  }
  async question(f) {
    const fields = f.fields ?? [];
    const multi = (x) => /array|multi/.test(x.type);
    const questions = fields.map((x) => ({ question: x.description ?? x.title, header: x.title ?? '', multiSelect: multi(x), options: (x.options ?? []).map((v) => ({ label: v.label ?? v.value, description: v.description ?? '' })) }));
    const r = await this.ask(f.id, 'AskUserQuestion', { questions }, {});
    if (!r) return;
    const done = r.behavior === 'allow';
    const answer = {};
    if (done) for (const [i, x] of fields.entries()) {
      const said = String(r.updatedInput.answers?.[questions[i].question] ?? '');
      const value = (l) => (x.options ?? []).find((v) => (v.label ?? v.value) === l)?.value ?? l;
      answer[x.key] = multi(x) ? said.split(', ').filter(Boolean).map(value) : value(said);
    }
    await (done ? api('POST', `/api/session/${f.sessionID}/form/${f.id}/reply`, { answer }) : api('DELETE', `/api/session/${f.sessionID}/form/${f.id}`))
      .catch((e) => console.error('✖ OpenCode sual cavabı:', e.message));
  }

  // ---------- idarə ----------
  async interrupt() {
    const cancelled = [...this.inbox.values()];
    if (this.sid) {
      for (const id of this.inbox.keys()) await api('DELETE', `/api/session/${this.sid}/inbox/${id}`).catch(() => {});
      await api('POST', `/api/session/${this.sid}/interrupt`);
    }
    this.inbox.clear();
    return { cancelled };
  }
  async stopTask() {}
  async applyFlagSettings() {}
  close() { if (this.sid && server) api('POST', `/api/session/${this.sid}/interrupt`).catch(() => {}); this.end(); }
}

// işçinin təlimatı OpenCode agent faylı kimi yazılır (bizim .runtime qovluğunda, layihədə yox).
// Adda məzmunun izi var: təlimat dəyişəndə yeni agent yaranır və söhbət ona keçir
async function writeAgent(name, body, officeTools, boss, cwd) {
  const tools = boss ? '' : (officeTools ?? []).map((t) => `\n\n## Office tool \`office_${t.name}\`\n${t.description}`).join('');
  const who = String(name ?? 'worker').replace(/[^\w-]+/g, '-');
  const text = `---\ndescription: ${JSON.stringify(`My Office: ${who}`)}\nmode: primary\n---\n${body ?? ''}${tools}\n`;
  const id = `${who}-${crypto.createHash('sha256').update(text).digest('hex').slice(0, 8)}`;
  const file = path.join(CONFIG, 'agents', `${id}.md`);
  if (!fs.existsSync(file)) fs.writeFileSync(file, text, { mode: 0o600 });
  // OpenCode yeni faylı bir az sonra görür
  for (let i = 0; i < 50; i++) {
    const { data } = await api('GET', `/api/agent?${new URLSearchParams({ 'location[directory]': cwd })}`);
    if (data.some((x) => (x.id ?? x.name) === id)) return id;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('OpenCode işçinin təlimatını görmədi, yenidən cəhd edin');
}

// ---------- ofis alətləri (OpenCode → ofis, MCP over HTTP) ----------
const GENERIC = {
  assign_task: 'Sends a task to a worker of a project. The worker starts right away in their own session.',
  ask_teammate: 'Ask a teammate in your office team for something you need. Their reply arrives later as a new message.',
};
const SCHEMAS = {
  assign_task: z.object({ project: z.string(), agent: z.string(), title: z.string(), task: z.string() }),
  ask_teammate: z.object({ agent: z.string(), title: z.string().describe('Short title: 3–7 words'), request: z.string().describe('Full request: they do not see this chat') }),
};
/** MCP sorğusu; açar səhvdirsə null */
export async function officeMcp(headers, m) {
  if (headers['x-office-mcp'] !== MCP_KEY) return null;
  const ok = (result) => ({ jsonrpc: '2.0', id: m.id, result });
  if (m.method === 'initialize') return ok({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'office', version: '1.0.0' } });
  if (m.method === 'ping') return ok({});
  if (m.method === 'tools/list') return ok({ tools: Object.keys(GENERIC).map((name) => ({ name, description: GENERIC[name], inputSchema: z.toJSONSchema(SCHEMAS[name]) })) });
  if (m.method === 'tools/call') {
    // kim çağırıb: OpenCode sessiyanın id-sini _meta-da göndərir
    const q = live.get(m.params?._meta?.['ai.opencode/sessionID']);
    const t = q?.o.officeTools?.find((x) => x.name === m.params.name);
    if (!t) return ok({ content: [{ type: 'text', text: 'This tool is not available in this chat.' }], isError: true });
    const args = SCHEMAS[t.name].safeParse(m.params.arguments);
    const r = args.success ? await t.run(args.data) : { text: `Wrong arguments: ${args.error.message}`, isError: true };
    return ok({ content: [{ type: 'text', text: r.text }], ...(r.isError ? { isError: true } : {}) });
  }
  return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } };
}

const inGit = (cwd) => new Promise((r) => execFile('git', ['rev-parse', '--is-inside-work-tree'], { cwd }, (e) => r(!e)));

export const opencode = {
  id: 'opencode',
  label: 'OpenCode',
  caps: { fast: false, rewindFiles: true, suggestions: false },
  query: (x) => new Query(x),
  async sessionMessages(id) {
    await ensure();
    return (await messagesOf(id)).filter((m) => m.type === 'user' || m.type === 'assistant')
      .map((m) => ({ type: m.type, uuid: uuidOf(m), parent_tool_use_id: null, message: { content: m.text ?? '' } }));
  },
  async rewindFiles({ sessionId, cwd, uuid, dryRun }) {
    try {
      if (!(await inGit(cwd))) return { canRewind: false, error: 'bu qovluqda git yoxdur, bu AI faylları yalnız git olan qovluqda geri qaytarır' };
      await ensure();
      const users = (await messagesOf(sessionId)).filter((m) => m.type === 'user');
      const from = users.find((m) => uuidOf(m) === uuid);
      if (!from) return { canRewind: false, error: 'mesaj OpenCode sessiyasında tapılmadı' };
      const { data: files } = await api('GET', `/api/session/${sessionId}/diff?from=${from.id}&to=${users.at(-1).id}`);
      const sum = (k) => files.reduce((n, f) => n + (f[k] ?? 0), 0);
      // söhbətin özü dəyişməsin deyə fayllar müvəqqəti surətdə (fork) geri qaytarılır
      if (!dryRun) {
        const fork = (await api('POST', `/api/session/${sessionId}/fork`, {})).data.id;
        try {
          const at = (await messagesOf(fork)).find((m) => uuidOf(m) === uuid);
          await api('POST', `/api/session/${fork}/revert/stage`, { messageID: at.id, files: true });
          await api('POST', `/api/session/${fork}/revert/commit`);
        } finally { await api('DELETE', `/api/session/${fork}`).catch(() => {}); }
      }
      return { canRewind: true, filesChanged: files.map((f) => path.resolve(cwd, f.file)), insertions: sum('additions'), deletions: sum('deletions') };
    } catch (e) { return { canRewind: false, error: e.message }; }
  },

  // ---------- qoşulma və modellər (panel və Map) ----------
  installed,
  // hesablar paneli (accounts.mjs): hansı provayderlərə daxil olunub — yalnız adlar, açarlar oxunmur
  authProviders() {
    try { return Object.keys(JSON.parse(fs.readFileSync(path.join(BASE, 'data', 'opencode', 'auth.json'), 'utf8'))); } catch { return []; }
  },
  // Terminal-da "auth login": ofisin öz OpenCode qovluğuna yazılsın deyə eyni XDG yolları ilə
  authCommand() {
    const env = Object.fromEntries(['config', 'data', 'cache', 'state'].map((k) => [`XDG_${k.toUpperCase()}_HOME`, path.join(BASE, k)]));
    return { bin: BIN, env: { ...env, OPENCODE_DISABLE_CLAUDE_CODE: '1' } };
  },
  async connect() { await install(); await ensure(); return this.models(); },
  stop() { const s = server; server = null; s?.child.kill(); s?.child.unref(); },
  async models() {
    if (!installed()) return [];
    // Terminal-da yeni AI-a daxil olunub: OpenCode girişləri açılanda oxuyur, işləyən söhbət yoxdursa yenidən açılır
    if (server?.ready && server.authAt !== this.authProviders().join() && !live.size) this.stop();
    await ensure();
    let data = [];
    // OpenCode model kataloqunu açılandan bir az sonra yükləyir
    for (let i = 0; !data.length && i < 20; i++) {
      if (i) await new Promise((r) => setTimeout(r, 500));
      ({ data } = await api('GET', '/api/model'));
    }
    return data.filter((m) => m.capabilities?.tools !== false && (m.type ?? 'chat') === 'chat')
      .map((m) => ({ id: `${m.providerID}/${m.id}`, name: m.name.replace(/\s*\(?free\)?$/i, ''), free: m.providerID === 'opencode', images: !!m.capabilities?.input?.includes('image') }));
  },
};
