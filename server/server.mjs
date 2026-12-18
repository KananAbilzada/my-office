// Lokal ofis serveri. Bütün qoşulmuş layihələri eyni vaxtda izləyir.
//   POST /event   ← hook.mjs (yalnız düzgün token ilə)
//   GET  /events  → brauzer (SSE: canlı hadisələr)
//   GET  /config  → bina (bütün layihələrin otaqları)
//   GET  /*       → web/ qovluğu və three.js
//
// Təhlükəsizlik:
//   - yalnız 127.0.0.1 ünvanında dinləyir (şəbəkədən əlçatan deyil)
//   - CORS başlığı YOXDUR: başqa saytlar hadisələri oxuya bilmir
//   - Host başlığı yoxlanılır: DNS rebinding hücumu işləmir
//   - POST /event üçün token lazımdır
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { ROOT, HOST, PORT, PROJECTS, RUNTIME, WORKSPACE, ensureToken, ensureUserFiles } from './lib.mjs';
import { loadProjects, composeBuilding, officeSettings } from './building.mjs';
import { createTasks } from './tasks.mjs';
import { providerOf, OTHER_AIS, otherAi } from './providers/index.mjs';
import { officeMcp } from './providers/officemcp.mjs';
import { accounts, openLogin } from './providers/accounts.mjs';
import { createHistory } from './history.mjs';
import { readAgentLog, toolUseIdOf, forkAgentTranscript, readSessionChat, copySession } from './agentlog.mjs';
import { OFFICE_ID, officeProject, rehberOptions, workerOptions, agentModel, officeAgentModel } from './office.mjs';
import { buildOrg } from './org.mjs';
import * as orgEdit from './orgedit.mjs';
import { servePortal, applyFeedback } from './portal.mjs';

const TOKEN = Buffer.from(ensureToken());
// Ofis (premium-app → web-premium) və onun modelləri (scripts/synty/premium → assets/synty/premium).
// Köhnə sadə ofis (/classic) 2026-11-29-da silindi.
const PREMIUM_DIR = path.join(ROOT, 'web-premium');
// Dizayn paketi: office.json → "design" (standart "demo"). /models/ → designs/<ad>/models/.
// Paketdə model yoxdursa, səhnə sadə formalarla (demo dizayn) qurulur. Bax: docs/DESIGN.md
const DESIGNS = path.join(ROOT, 'designs');
const designName = () => (typeof officeSettings().design === 'string' && /^[\w-]{1,40}$/.test(officeSettings().design) ? officeSettings().design : 'demo');
const designModels = () => path.join(DESIGNS, designName(), 'models');
function designInfo() {
  const dir = designModels();
  const has = (f) => fs.existsSync(path.join(dir, f));
  let characters = [];
  try { characters = fs.readdirSync(dir).filter((f) => /^SK_Chr_.+\.gltf$/.test(f)).map((f) => f.slice(0, -5)); } catch {}
  return { name: designName(), props: has('office_props.gltf'), anims: has('synty_anims.glb'), characters };
}

// ---------- layihələr və bina ----------
// first run (or a deleted file): copy the starting rules and the Demo Studio from defaults/
for (const f of ensureUserFiles()) console.log(`+ ${f} (from defaults/)`);
let projects = loadProjects();
let config = composeBuilding(projects);

let reloadTimer;
function scheduleReload() {
  clearTimeout(reloadTimer);
  reloadTimer = setTimeout(() => {
    projects = loadProjects();
    config = composeBuilding(projects);
    broadcast({ type: 'config', config });
    console.log(`↻ Bina yeniləndi: ${projects.map((p) => p.id).join(', ') || '(layihə yoxdur)'}`);
  }, 300);
}
fs.mkdirSync(PROJECTS, { recursive: true });
fs.watch(PROJECTS, { recursive: true }, scheduleReload);
fs.watchFile(path.join(RUNTIME, 'links.json'), { interval: 1000 }, scheduleReload);

// hadisə hansı layihəyə aiddir: cwd-ni ehtiva edən ən dərin layihə qovluğu
function projectOf(cwd) {
  if (typeof cwd !== 'string') return null;
  let best = null;
  for (const p of projects) {
    if (p.error) continue;
    const rel = path.relative(p.path, path.resolve(cwd));
    const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
    if (inside && (!best || p.path.length > best.path.length)) best = p;
  }
  return best;
}

// ---------- canlı hadisələr ----------
const clients = new Set();
// son hadisələr (Fəaliyyət lenti) diskdə saxlanılır ki, səhifə və ya server yenidən açılanda itməsin
const EVENTS_FILE = path.join(RUNTIME, 'events.json');
const recent = (() => { try { return JSON.parse(fs.readFileSync(EVENTS_FILE, 'utf8')); } catch { return []; } })();
let eventsTimer;
function saveEvents() {
  clearTimeout(eventsTimer);
  eventsTimer = setTimeout(() => {
    fs.writeFile(EVENTS_FILE, JSON.stringify(recent), { mode: 0o600 }, () => fs.chmod(EVENTS_FILE, 0o600, () => {}));
  }, 500);
}
function broadcast(msg) {
  const line = `data: ${JSON.stringify(msg)}\n\n`;
  for (const res of clients) res.write(line);
}

const tasks = createTasks({
  onHook: (ev) => acceptEvent(ev, true),
  // ofisin özü yaratdığı hadisələr (məs. dayandırılan işçinin sonu) tapşırıq tarixçəsinə də düşür
  broadcast: (msg) => { if (msg.type === 'event' && msg.ev.stopped) history.observe(msg.ev); broadcast(msg); },
  getProject: (id) => (id === OFFICE_ID ? officeProject() : projects.find((p) => p.id === id && !p.error)),
  storeFile: path.join(RUNTIME, 'tasks.json'),
  // standart model və effort: office.json → "model", "effort" (hər tapşırıqda yenidən oxunur)
  defaults: () => { const o = officeSettings(); return { model: o.model, effort: o.effort, chrome: o.chrome }; },
  // işçinin öz modeli (agents/<agent>.md → model:; "inherit" → office.json-dakı model). Rəhbər: office.json → agentModels.main
  modelFor: (c) => (c.project === OFFICE_ID ? officeAgentModel(officeSettings(), c.agent) : agentModel(c.project, c.agent, officeSettings().model)),
  // uzun söhbət ~250k pəncərədə avtomatik sıxışdırılır (1M-ə qədər böyüməsin): office.json → "compactWindow"
  compactWindow: () => officeSettings().compactWindow,
  sessionOptions: (c) => (c.project === OFFICE_ID ? rehberOptions({ projects, assign: handoff })
    // layihə işçisi komanda yoldaşından (adətən lead-dən) nəsə istəyə bilər: ask_teammate
    : c.agent !== 'main' ? workerOptions({ projects, from: { project: c.project, agent: c.agent, conv: c.id }, ask: handoff }) : {}),
  // ask_teammate: işçinin cavabı soruşanın söhbətinə qayıdır
  onReply: (r, { ok, stopped, text, from }) => {
    const name = r.toName ?? from.agent;
    const body = ok ? (text || '(no text in the reply)') : stopped ? 'The user stopped this request before it finished.' : 'The request ended with an error before it finished.';
    // soruşanın söhbəti bu arada silinibsə, cavab itməsin: yeni söhbətə düşür
    let conv = r.conv;
    try { tasks.convExists(r.project, r.agent, conv) || (conv = tasks.newConv(r.project, r.agent).conv); } catch {}
    tasks.start(r.project, r.agent,
      `💬 Reply from ${name} (${from.agent}) to your request "${r.title}":\n\n${body}`,
      undefined, [], conv,
      `💬 ${name} cavab verdi: ${r.title}\n\n${ok ? body : stopped ? 'İstək dayandırıldı.' : 'İstək xəta ilə bitdi.'}`);
  },
});
const history = createHistory({ broadcast, file: path.join(RUNTIME, 'history.json') });
// launchd servisi yenidən başladanda (SIGTERM) son dəyişikliklər itməsin
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    try { tasks.flush(); history.flush(); } catch (e) { console.error(`✖ Yadda saxlanmadı: ${e.message}`); }
    process.exit(0);
  });
}
// ofis bağlananda arxa planda işləyən köməkçilər öldü: tarixçədə "İşləyir" kimi ilişib qalmasınlar
for (const h of tasks.interruptedAtStart) {
  const id = toolUseIdOf(h.session, h.id);
  if (id) history.update(id, { status: 'stopped', result: 'Ofis yenidən başladı — iş yarımçıq qaldı (saxlanılıb, davam etdirmək olar)', end: Date.now() }); // ölən proses onu "bitdi" kimi də bildirə bilər — əslində yarımçıq qalıb
}

// tapşırıq yalnız layihədə olan işçiyə verilə bilər (Rəhbər "main" və ya project.json-dakı agent).
// Ofisin Rəhbəri ("office") yalnız "main"-dir.
function checkAgent(projectId, agent = 'main') {
  if (projectId === OFFICE_ID) {
    if (agent !== 'main') throw new Error('Ofisdə yalnız Rəhbər var');
    return agent;
  }
  const p = projects.find((x) => x.id === projectId && !x.error);
  if (!p) throw new Error('Layihə tapılmadı');
  if (agent !== 'main' && !(p.people ?? []).some((x) => x.agent === agent)) throw new Error('Bu layihədə belə işçi yoxdur');
  return agent;
}

// ---------- Rəhbərin tapşırıq vərəqi ----------
// Rəhbər assign_task çağıranda işçinin sessiyası dərhal başlayır. İşçi komanda yoldaşından istəyəndə
// (ask_teammate) soruşan vərəqi masaya aparır; çatanda səhifə /api/handoff/delivered göndərir.
// Ofis açıq deyilsə, dərhal başlayır; səhifə cavab vermirsə, ən çox HANDOFF_WAIT gözləyir.
const HANDOFF_WAIT = 60_000;
const handoffs = new Map(); // id → { id, project, agent, title, task, timer }
// from: { project, agent, conv } — işçi komanda yoldaşından istəyir (ask_teammate): vərəqi soruşan özü aparır
function handoff({ project, agent, title, task, from }) {
  if (typeof task !== 'string' || !task.trim()) throw new Error('Tapşırıq boşdur');
  if (agent === 'main') throw new Error('Tapşırığı layihənin işçisinə verin, Rəhbərə yox');
  checkAgent(project, agent);
  if (from && (from.project !== project || from.agent === agent)) throw new Error('Only a teammate in your own team, not yourself');
  const p = projects.find((x) => x.id === project);
  const person = p.people.find((x) => x.agent === agent);
  const h = { id: crypto.randomUUID(), project, agent, title: String(title || '').slice(0, 120) || 'Tapşırıq', task: task.trim(), ...(from ? { from } : {}) };
  if (!clients.size || !from) deliver(h);
  else {
    handoffs.set(h.id, h);
    h.timer = setTimeout(() => deliverId(h.id), HANDOFF_WAIT);
    broadcast({ type: 'handoff', ...publicHandoff(h) });
  }
  return `${person.name} (${p.room ?? p.id})`;
}
const publicHandoff = (h) => ({ id: h.id, project: h.project, agent: h.agent, title: h.title, ...(h.from ? { from: h.from.agent } : {}) });
function deliverId(id) {
  const h = handoffs.get(id);
  if (!h) return false;
  handoffs.delete(id);
  clearTimeout(h.timer);
  deliver(h);
  return true;
}
function deliver(h) {
  broadcast({ type: 'handoff-done', id: h.id });
  // Rəhbərin tapşırığı işçinin hazırkı söhbətinə qarışmır (o başqa işlə məşğul ola bilər): həmişə yeni söhbət açılır.
  // Komanda yoldaşının istəyi isə: eyni söhbətindən gələn davam istəkləri əvvəlki söhbətə düşür (yeni tapşırıq deyil)
  try {
    if (h.from) {
      const { conv, followUp, back } = tasks.teammateConv(h.project, h.agent, h.from);
      const people = projects.find((x) => x.id === h.project)?.people ?? [];
      const asker = people.find((x) => x.agent === h.from.agent)?.name ?? h.from.agent;
      const me = people.find((x) => x.agent === h.agent)?.name ?? h.agent;
      tasks.setReplyTo(h.project, h.agent, conv, { ...h.from, title: h.title, toName: me });
      const prompt = back
        ? `🙋 ${asker} (${h.from.agent}) writes back about what you asked them from this chat: ${h.title}\n\n${h.task}\n\n[Office note: this comes from ${asker}'s work on the request you sent them earlier in this chat — use what you already know here. Your final message is sent back to ${asker} automatically, so end with a clear answer for them. If it needs the user's decision, say so in that answer.]`
        : followUp
        ? `🙋 Follow-up from ${asker} (${h.from.agent}): ${h.title}\n\n${h.task}\n\n[Office note: ${asker} came back with this in the same thread as their earlier request(s) above — it continues that work, it is not a new unrelated task. Use what you already did and know here. Your final message is sent back to them automatically, so end with a clear answer for them (what you did, file paths). If it needs the user's decision or a change outside your rules, say so in that answer.]`
        : `🙋 Request from ${asker} (${h.from.agent}): ${h.title}\n\n${h.task}\n\n[Office note: your teammate ${asker} walked over and asked you this. If they come back about the same work, it will arrive in this chat as a follow-up. Your final message in this chat is sent back to them automatically, so end with a clear answer for them (what you did, file paths). If it needs the user's decision or a change outside your rules, say so in that answer.]`;
      tasks.start(h.project, h.agent, prompt, undefined, [], conv, `🙋 ${asker}: ${h.title}\n\n${h.task}`);
    } else {
      const { conv } = tasks.newConv(h.project, h.agent);
      tasks.start(h.project, h.agent, `📄 Rəhbərdən tapşırıq: ${h.title}\n\n${h.task}`, undefined, [], conv);
    }
  } catch (e) { console.error(`✖ Tapşırıq ${h.project}:${h.agent} işçisinə verilmədi: ${e.message}`); }
}

// ---------- yoxlamalar ----------
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
// Tapşırıq API-si Claude-u işə salır, ona görə yalnız ofisin öz səhifəsindən gələn sorğuları qəbul edir:
// başqa sayt bu başlığı CORS icazəsi olmadan göndərə bilmir, Origin də yoxlanılır.
const ORIGINS = new Set([`http://${HOST}:${PORT}`, `http://localhost:${PORT}`]);
const uiRequestOk = (req) =>
  req.headers['x-office-ui'] === '1' &&
  ORIGINS.has(req.headers.origin) &&
  (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin');

function readJson(req, limit = 32_000) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > limit) { reject(new Error('Çox böyük')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(e); } });
  });
}
// Tapşırığa yapışdırılan şəkillər: { media_type, data (base64), thumb (kiçik data: URL, söhbətdə göstərmək üçün) }
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // Claude API-nin bir şəkil üçün limiti
function checkImages(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_IMAGES) throw new Error(`Ən çox ${MAX_IMAGES} şəkil göndərmək olar`);
  return list.map((img) => {
    const { media_type, data, thumb } = img ?? {};
    if (!IMAGE_TYPES.has(media_type)) throw new Error('Yalnız PNG, JPEG, GIF və WebP şəkilləri olar');
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('Şəkil zədələnib');
    if (data.length * 0.75 > MAX_IMAGE_BYTES) throw new Error('Şəkil çox böyükdür (ən çox 5 MB)');
    const okThumb = typeof thumb === 'string' && thumb.length < 60_000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(thumb);
    return { media_type, data, thumb: okThumb ? thumb : null };
  });
}
// Tapşırığa əlavə olunan digər fayllar (PDF, mətn, arxiv...): { name, data (base64) }.
// Layihənin .claude/uploads/ qovluğuna yazılır (agentin işçi qovluğunun içi: icazə sorğusu olmadan Read ilə açır),
// yolu mesaja əlavə olunur. PDF həm də sənəd bloku kimi gedir: aləti olmayan söhbətlər (Rəhbər, köməkçi) də oxuyur.
const MAX_FILES = 10;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
function checkFiles(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_FILES) throw new Error(`Ən çox ${MAX_FILES} fayl göndərmək olar`);
  return list.map((f) => {
    const { name, data } = f ?? {};
    const base = typeof name === 'string' ? path.basename(name).replace(/[\u0000-\u001f/\\:]/g, '_').slice(0, 120) : '';
    if (!base || base === '.' || base === '..') throw new Error('Faylın adı yoxdur');
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error(`${base}: fayl zədələnib`);
    const buf = Buffer.from(data, 'base64');
    if (buf.length > MAX_FILE_BYTES) throw new Error(`${base}: fayl çox böyükdür (ən çox 15 MB)`);
    return { name: base, buf };
  });
}
const sizeText = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
function saveUploads(projectId, files) {
  if (!files.length) return { note: '', docs: [], names: '' };
  const project = projectId === OFFICE_ID ? officeProject() : projects.find((x) => x.id === projectId && !x.error);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const dir = path.join(project.path, '.claude', 'uploads', `${stamp}-${crypto.randomBytes(2).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true });
  const used = new Set();
  const lines = [], docs = [];
  for (const f of files) {
    let name = f.name;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = f.name.replace(/(\.[^.]*)?$/, (ext) => `-${i}${ext}`);
    used.add(name.toLowerCase());
    const file = path.join(dir, name);
    fs.writeFileSync(file, f.buf);
    const pdf = /\.pdf$/i.test(name) && f.buf.subarray(0, 5).toString('latin1') === '%PDF-';
    if (pdf) docs.push({ media_type: 'application/pdf', data: f.buf.toString('base64'), thumb: null, name });
    lines.push(`- ${file} (${sizeText(f.buf.length)})${pdf ? ' — PDF, məzmunu bu mesajda da var' : ''}`);
  }
  return {
    note: `[İstifadəçi fayl əlavə etdi, diskdə saxlanıb — lazım olanda Read ilə aç:\n${lines.join('\n')}]`,
    docs,
    names: files.map((f) => f.name).join(' · '),
  };
}
// söhbət id-si: yalnız qısa, sadə simvollar (yoxdursa — işçinin son söhbəti)
const convId = (v) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : undefined);
// "+ Layihə": layihənin qovluğu. Mac-də qovluq seçmə pəncərəsi açılır (brauzer tam yolu vermir)
function pickFolder() {
  if (process.platform !== 'darwin') return Promise.resolve({ unsupported: true });
  return new Promise((resolve) => execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Layihənin qovluğunu seçin")'], { timeout: 600_000 },
    (err, out) => resolve(err ? (/-128/.test(String(err.message)) ? { cancelled: true } : { error: 'Qovluq seçilmədi' }) : { path: String(out).trim().replace(/\/+$/, '') || '/' })));
}
const folderOf = (f) => path.resolve(String(f).trim().replace(/^~(?=\/|$)/, os.homedir()));
// qovluğu ofisə qoşur: npm run connect ilə eyni (hook-lar və agentlər qısayolu)
const connectFolder = (id, folder, room) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'scripts', 'connect.mjs'), id, folder, '--room', room], { cwd: ROOT, timeout: 60_000 },
  (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).replace(/^✖\s*/, '').trim())) : resolve())));

const json = (res, code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));

async function handleApi(req, res, pathname) {
  if (req.method !== 'POST' || !uiRequestOk(req)) return json(res, 403, { error: 'İcazə yoxdur' });
  try {
    // tapşırığa şəkil əlavə oluna bilər (base64), ona görə yalnız burada limit böyükdür
    const b = await readJson(req, pathname === '/api/task' ? 60_000_000 : pathname.startsWith('/api/org/') ? 400_000 : 32_000);
    switch (pathname) {
      case '/api/task': {
        const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
        const images = checkImages(b.images);
        const files = checkFiles(b.files);
        if (!prompt && !images.length && !files.length) return json(res, 400, { error: 'Tapşırıq boşdur' });
        const agent = checkAgent(b.project, b.agent);
        const up = saveUploads(b.project, files);
        const withFiles = [prompt, up.note].filter(Boolean).join('\n\n');
        const sent = withFiles;
        const display = [prompt, up.names && `📎 ${up.names}`].filter(Boolean).join('\n\n');
        return json(res, 200, { ok: true, ...tasks.start(b.project, agent, sent, b.mode, [...images, ...up.docs], convId(b.conv), display) });
      }
      case '/api/handoff/delivered':
        return json(res, 200, { ok: deliverId(String(b.id ?? '')) });
      case '/api/answer':
        return json(res, tasks.answer(b.id, b) ? 200 : 404, { ok: true });
      case '/api/stop':
        await tasks.stop(b.project, b.agent, convId(b.conv));
        return json(res, 200, { ok: true });
      case '/api/stop-helper':
        return json(res, 200, { ok: await tasks.stopHelper(b.project, b.agent, convId(b.conv), String(b.task ?? '')) });
      // ofis xəritəsi: kim kimə tabedir, qaydalar, access, canlı vəziyyət (hər dəfə fayllardan qurulur)
      case '/api/org':
        // redaktədən dərhal sonra da təzə olsun (fayl izləyicisi binanı bir az sonra yeniləyir)
        if (b.fresh) projects = loadProjects();
        return json(res, 200, buildOrg({ projects, states: tasks.snapshot().states }));
      // xəritədən redaktə: fayllara yazılır (server/orgedit.mjs), bina projects/ izləyicisi ilə özü yenilənir
      case '/api/org/agent':
        orgEdit.updateAgent(String(b.project), String(b.agent), b.patch ?? {});
        return json(res, 200, { ok: true });
      case '/api/org/agent/add':
        return json(res, 200, { ok: true, ...orgEdit.addAgent({ ...b, project: String(b.project) }) });
      case '/api/org/agent/remove':
        orgEdit.removeAgent(String(b.project), String(b.agent));
        return json(res, 200, { ok: true });
      case '/api/org/folder/pick':
        return json(res, 200, await pickFolder());
      // folder: "new" → workspace/<id> (yeni boş qovluq), və ya kompüterdəki mövcud qovluq; yoxdursa otaq qovluqsuz yaranır
      case '/api/org/project/add': {
        const existing = typeof b.folder === 'string' && b.folder && b.folder !== 'new' ? folderOf(b.folder) : null;
        if (existing && !fs.statSync(existing, { throwIfNoEntry: false })?.isDirectory()) return json(res, 400, { error: `Qovluq tapılmadı: ${existing}` });
        if (existing && (`${ROOT}${path.sep}`.startsWith(`${existing}${path.sep}`) || existing.startsWith(`${PROJECTS}${path.sep}`) || existing === os.homedir() || existing === path.parse(existing).root)) return json(res, 400, { error: 'Bu qovluq layihə ola bilməz: layihənin öz qovluğunu seçin' });
        const r = orgEdit.addProject({ id: b.id, room: b.room });
        const folder = existing ?? (b.folder === 'new' ? path.join(WORKSPACE, r.id) : null);
        if (folder) {
          if (!existing) fs.mkdirSync(folder, { recursive: true });
          await connectFolder(r.id, folder, r.room);
          projects = loadProjects();
        }
        return json(res, 200, { ok: true, ...r, ...(folder ? { folder } : {}) });
      }
      case '/api/org/routing':
        orgEdit.updateRouting(String(b.project), String(b.room ?? b.project), Array.isArray(b.lines) ? b.lines : []);
        return json(res, 200, { ok: true });
      case '/api/org/rules':
        orgEdit.updateOfficeRules(String(b.which), b.sections);
        return json(res, 200, { ok: true });
      case '/api/org/office':
        orgEdit.updateOffice(b.patch ?? {});
        return json(res, 200, { ok: true });
      // layihə portalındakı rəylər: əvvəl fayla yazılır, sonra işçiyə deyilir (işçi alınmasa da, rəylər itmir)
      case '/api/portal/apply': {
        const p = projects.find((x) => x.id === b.project && !x.error);
        if (!p) return json(res, 404, { error: 'Layihə tapılmadı' });
        const { feedback, text } = applyFeedback(p, b.changes);
        try {
          const agent = checkAgent(p.id, p.portal.agent);
          tasks.start(p.id, agent, text);
          return json(res, 200, { ok: true, feedback, told: (p.people ?? []).find((x) => x.agent === agent)?.name ?? agent });
        } catch (e) { return json(res, 200, { ok: true, feedback, error: e.message }); }
      }
      case '/api/conv/new':
        return json(res, 200, { ok: true, ...tasks.newConv(b.project, checkAgent(b.project, b.agent), b.mode) });
      case '/api/conv/fast':
        return json(res, 200, { ok: true, ...(await tasks.setFast(b.project, checkAgent(b.project, b.agent), convId(b.conv), !!b.on)) });
      // AI siyahısı: Claude modelləri paneldədir, ChatGPT və Gemini modellərini öz mühərrikləri verir (quraşdırılıb və daxil olunubsa)
      case '/api/ai': {
        const ais = await Promise.all(OTHER_AIS.map(async (a) => {
          const installed = a.provider.installed();
          const signedIn = installed ? !!(await a.provider.account().catch(() => null)) : false;
          const models = signedIn ? await a.provider.models().catch(() => []) : [];
          return { id: a.id, name: a.name, engine: a.engine, size: a.size, connect: a.connect, installed, signedIn, models: models.map((m) => ({ ...m, group: a.name })) };
        }));
        return json(res, 200, { ais: ais.map(({ models, ...a }) => a), models: ais.flatMap((a) => a.models) });
      }
      // hələ söhbəti olmayan işçi hansı AI ilə başlayacaq
      case '/api/ai/own': {
        const office = officeSettings().model;
        const agent = checkAgent(b.project, b.agent);
        const model = (b.project === OFFICE_ID ? officeAgentModel(officeSettings(), agent) : agentModel(b.project, agent, office)) ?? office ?? null;
        return json(res, 200, { ownModel: model, caps: providerOf(model).caps });
      }
      // istifadəçi “＋ ChatGPT qoş” / “＋ Gemini qoş” basdı: mühərrik quraşdırılır və giriş brauzerdə açılır
      case '/api/ai/connect': {
        const a = otherAi(b.id ?? 'chatgpt');
        if (!a) return json(res, 400, { error: 'naməlum AI' });
        return json(res, 200, { installed: true, ...(await a.provider.login()) });
      }
      // AI hesabları paneli: hansı AI hansı hesabla (yerli fayl, token getmir)
      case '/api/ai/accounts':
        return json(res, 200, { accounts: await accounts() });
      // "Daxil ol / Hesabı dəyiş": Terminal-da giriş açılır (macOS); başqa sistemdə əmr qaytarılır
      case '/api/ai/login':
        if (b.id !== 'claude' && !otherAi(b.id)) return json(res, 400, { error: 'naməlum AI' });
        return json(res, 200, await openLogin(b.id));
      case '/api/conv/model':
        return json(res, 200, { ok: true, ...tasks.setModel(b.project, checkAgent(b.project, b.agent), convId(b.conv), typeof b.model === 'string' && b.model ? b.model : null) });
      case '/api/conv/delete':
        tasks.removeConv(b.project, b.agent, convId(b.conv));
        return json(res, 200, { ok: true });
      // söhbətdə əvvəlki mesaja qayıtmaq (Claude Code-dakı "rewind" kimi): əvvəl nəyin dəyişəcəyini göstəririk
      // sub-agent kimi ötürülmüş tapşırığın söhbəti (işçinin öz söhbəti olmayanda paneldə göstərilir)
      case '/api/task-log': {
        const item = history.get(String(b.id ?? ''));
        if (!item || item.source === 'user') return json(res, 404, { error: 'Tapşırıq tapılmadı' });
        const log = readAgentLog(item.id, item.session);
        // model: transkriptdə yazılan (dəqiq); hələ yoxdursa — agentin öz "model:" sahəsi, yoxsa ötürənin sessiyası (miras)
        let model = log.model, guess = false;
        if (!model) {
          guess = true;
          let own = null;
          try {
            const md = fs.readFileSync(path.join(PROJECTS, item.project, 'agents', `${item.agent}.md`), 'utf8');
            own = md.match(/^---\n[\s\S]*?^model:\s*(\S+)\s*$[\s\S]*?^---/m)?.[1] ?? null;
          } catch {}
          model = (own && own !== 'inherit' ? own : null) ?? tasks.modelOfSession(item.session) ?? officeSettings().model ?? null;
        }
        // paneldən bu işçiyə yazdığınız mesajlar: transkriptdə tapılanlar "Siz" kimi görünür, hələ çatmayanlar gözləyir
        const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
        const pending = [];
        for (const r of item.relays ?? []) {
          const hit = log.messages.find((m) => m.role === 'user' && !m.you && norm(m.text) === norm(r.text) && (!m.t || m.t >= r.t - 60_000));
          if (hit) hit.you = true;
          else if (!log.messages.some((m) => m.role === 'user' && m.t >= r.t)) pending.push(r);
        }
        return json(res, 200, { ok: true, ...log, pending, model, modelGuess: guess, effort: officeSettings().effort ?? null });
      }
      // ötürülmüş tapşırığın söhbətinə yazmaq (Claude-dakı kimi): mesaj tapşırığı verənin söhbətinə gedir,
      // o, işçini SendMessage ilə həmin söhbətdə qaldığı yerdən davam etdirir
      // köhnə söhbəti (Tapşırıqlardakı kart) yenidən açmaq: ofisdə nişanı yoxdursa (terminaldan verilib, silinib,
      // geri qayıdanda fork olunub) — sessiyanın surəti yeni nişan kimi açılır və Claude onu qaldığı yerdən davam edir
      case '/api/session/open': {
        const agent = checkAgent(b.project, b.agent);
        const session = String(b.session ?? '');
        if (!/^[\w-]{8,}$/.test(session)) return json(res, 400, { error: 'Sessiya id-si yanlışdır' });
        const existing = tasks.convForSession(b.project, agent, session);
        if (existing) return json(res, 200, { ok: true, conv: existing });
        const log = readSessionChat(session);
        if (!log.found) return json(res, 409, { error: 'Bu söhbətin Claude transkripti diskdə tapılmadı (silinib) — davam etmək üçün yeni söhbət açın.' });
        const sessionId = crypto.randomUUID();
        if (!copySession(session, sessionId)) return json(res, 409, { error: 'Söhbəti köçürmək alınmadı' });
        const chat = [...log.messages, { role: 'note', text: '↺ Köhnə söhbət yenidən açıldı — yazdığınız mesajla qaldığı yerdən davam edir', t: Date.now() }];
        const title = typeof b.title === 'string' ? b.title : log.messages.find((m) => m.role === 'user')?.text;
        return json(res, 200, { ok: true, ...tasks.adoptTask(b.project, agent, { fromSession: session, title, sessionId, chat }) });
      }
      // ötürülmüş (bitmiş) tapşırığı işçinin öz söhbəti kimi açmaq: ayrıca nişan, yazanda işçi birbaşa davam edir
      case '/api/task-log/open': {
        const item = history.get(String(b.id ?? ''));
        if (!item || item.source === 'user') return json(res, 404, { error: 'Tapşırıq tapılmadı' });
        const existing = tasks.convForTask(item.id);
        if (existing) return json(res, 200, { ok: true, project: item.project, agent: item.agent, conv: existing });
        if (item.status === 'running') return json(res, 409, { error: 'Tapşırıq hələ işləyir — bitəndən sonra ayrıca söhbət kimi açmaq olar.' });
        const log = readAgentLog(item.id, item.session);
        const sessionId = crypto.randomUUID();
        if (!log.found || !forkAgentTranscript(item.id, item.session, sessionId)) {
          return json(res, 409, { error: 'Bu tapşırığın söhbəti (Claude-un transkripti) tapılmadı — davam etmək üçün işçiyə yeni söhbətdə yazın.' });
        }
        const people = projects.find((x) => x.id === item.project)?.people ?? [];
        const giver = item.source === 'main' ? 'Rəhbər' : (people.find((x) => x.agent === item.source)?.name ?? item.source);
        const name = people.find((x) => x.agent === item.agent)?.name ?? item.agent;
        let first = true;
        const chat = [];
        for (const m of log.messages) {
          if (m.role === 'tools') continue; // adi söhbətdə alət addımları göstərilmir
          if (m.role === 'user' && first) { chat.push({ role: 'user', text: `📋 ${giver}-dən tapşırıq: ${m.text}`, t: m.t }); first = false; continue; }
          chat.push({ role: m.role, text: m.text, t: m.t ?? item.t });
        }
        chat.push({ role: 'note', text: `📋 ${giver}-in tapşırığı ayrıca söhbət kimi açıldı — yazdığınız mesaj birbaşa ${name}-ə gedir`, t: Date.now() });
        const note = `[Office note: this conversation started as a task that ${giver} delegated to you — you ran it as ${giver}'s sub-agent and your final report went to ${giver}. The user has now opened it in your own panel and continues it directly with you: reply to the user, not to ${giver}. Everything above is your own earlier work on it.]`;
        const r = tasks.adoptTask(item.project, item.agent, { taskId: item.id, title: item.title, sessionId, chat, note });
        return json(res, 200, { ok: true, project: item.project, agent: item.agent, ...r });
      }
      case '/api/task-log/send': {
        const item = history.get(String(b.id ?? ''));
        const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
        if (!item || item.source === 'user') return json(res, 404, { error: 'Tapşırıq tapılmadı' });
        if (!prompt) return json(res, 400, { error: 'Mesaj boşdur' });
        const owner = tasks.ownerOf(item.id);
        if (!owner) return json(res, 409, { error: 'Bu tapşırığı verən söhbət ofisdə tapılmadı (silinib) — işçiyə yeni söhbətdə yazın.' });
        const p = projects.find((x) => x.id === item.project);
        const name = p?.people?.find((x) => x.agent === item.agent)?.name ?? item.agent;
        // Sub-agent ötürənin sessiyasında yaşayır: ona yalnız ötürənin SendMessage-i çatır. Ötürən sadəcə poçtalyondur —
        // mesaj işçiyə yazılıb, cavabı işçi öz panelində verir; ötürən özü cavab vermir, şərh yazmır.
        const wrapped = `[Office relay — not addressed to you. The user is writing directly to ${name} from ${name}'s own panel, inside the task "${item.title}". Your only job: pass the message below to ${name} word for word with SendMessage (to: '${owner.agentId}') — do not start a new agent. Do NOT answer it, summarize it, or comment on it yourself; ${name} answers the user directly in their own panel. After sending, if you were in the middle of something, simply carry on with it; otherwise end your turn with no text. When ${name} finishes this, do not report it to the user unless it changes your own work.]\n\n${prompt}`;
        const r = tasks.start(owner.project, owner.agent, wrapped, undefined, [], owner.conv, prompt, { relay: name, relayAgent: item.agent });
        history.update(item.id, { status: 'running', end: undefined, result: undefined, relays: [...(item.relays ?? []), { text: prompt, t: Date.now() }].slice(-50) });
        return json(res, 200, { ok: true, ...owner, ...r });
      }
      case '/api/rewind/preview':
        return json(res, 200, { ok: true, ...(await tasks.rewindPreview(b.project, checkAgent(b.project, b.agent), convId(b.conv), String(b.uuid ?? ''))) });
      case '/api/rewind':
        return json(res, 200, { ok: true, ...(await tasks.rewind(b.project, checkAgent(b.project, b.agent), convId(b.conv), String(b.uuid ?? ''), {
          code: !!b.code, conversation: !!b.conversation,
        })) });
      default:
        return json(res, 404, { error: 'Tapılmadı' });
    }
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
}
const tokenOk = (req) => {
  const got = Buffer.from(String(req.headers['x-office-token'] || ''));
  return got.length === TOKEN.length && crypto.timingSafeEqual(got, TOKEN);
};

// ---------- statik fayllar ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.svg': 'image/svg+xml',
};
function serveFile(res, baseDir, rel) {
  const file = path.normalize(path.join(baseDir, rel));
  if (!file.startsWith(baseDir + path.sep)) return void res.writeHead(403).end();
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return void res.writeHead(404).end('Tapılmadı');
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    fs.createReadStream(file).pipe(res);
  });
}

// sessiya hadisəsi (Claude hook-u və ya başqa provayder): işçiyə bağlanır, tarixçəyə və ofisə gedir.
// Yalnız ofisin öz söhbətləri: layihə qovluğunda terminalda və ya Claude app-da açılmış Claude Code sessiyası
// ofisə düşmür (ChatGPT və Gemini-nin öz proqramlarındakı söhbətlər də düşmür; hamısı eyni qaydada).
function acceptEvent(ev, fromOffice = false) {
  const project = ev && typeof ev.hook === 'string' ? projectOf(ev.cwd) : null;
  // ofisin söhbəti: sessiya ofisdə tanınır (Claude), ya da hadisəni ofisin özü işə saldığı AI göndərib
  const direct = project ? tasks.agentForSession(ev.session_id) ?? (fromOffice ? ev.agent_type ?? 'main' : null) : null;
  if (project && direct) {
    ev.project = project.id;
    // ofisdən birbaşa agentə verilmiş sessiyanın hadisələri həmin agentə aiddir
    const owner = direct !== 'main' ? direct : null;
    // sessiyanın sahibi: işçinin köməkçi sub-agenti (web-fetch, Explore...) layihədə yoxdursa,
    // onun işi Rəhbərə yox, bu işçiyə yazılır
    if (owner) ev.owner = owner;
    if (owner && !ev.agent_type) ev.agent_type = owner;
    // işçinin başqa söhbəti hələ işləyir: bu söhbətin bitməsi onu "Idle" etməməlidir
    if (ev.hook === 'Stop' && tasks.busyElsewhere(ev.session_id)) ev.busy = true;
    ev.t = Date.now();
    tasks.observe(ev);
    history.observe(ev);
    recent.push(ev);
    if (recent.length > 300) recent.shift();
    saveEvents();
    broadcast({ type: 'event', ev });
  }
}

const server = http.createServer((req, res) => {
  if (!ALLOWED_HOSTS.has(req.headers.host)) return void res.writeHead(421).end('Yanlış host');
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === 'POST' && url.pathname === '/event') {
    if (!tokenOk(req)) return void res.writeHead(401).end();
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 64_000) req.destroy(); });
    req.on('end', () => {
      try {
        acceptEvent(JSON.parse(body));
      } catch {}
      res.writeHead(204).end();
    });
    return;
  }

  // ofis alətləri Claude-dan başqa AI-lar üçün (MCP over HTTP): hər söhbətin öz gizli ünvanı var (providers/officemcp.mjs)
  if (url.pathname.startsWith('/mcp/ai/')) {
    if (req.method !== 'POST') return void res.writeHead(405).end();
    readJson(req, 200_000).then(async (m) => {
      const r = await officeMcp(url.pathname.slice('/mcp/ai/'.length), m);
      if (r === null) return void res.writeHead(404).end();
      if (r === undefined) return void res.writeHead(202).end();
      json(res, 200, r);
    }).catch((e) => json(res, 400, { error: e.message }));
    return;
  }

  if (url.pathname.startsWith('/api/')) return void handleApi(req, res, url.pathname);
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end();

  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write(`data: ${JSON.stringify({ type: 'snapshot', config, recent: recent.slice(-150), tasks: tasks.snapshot(), history: history.list(), handoffs: [...handoffs.values()].map(publicHandoff) })}\n\n`);
    clients.add(res);
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    req.on('close', () => { clearInterval(ping); clients.delete(res); });
    return;
  }
  if (url.pathname === '/config') {
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...config, design: designInfo() }));
    return;
  }
  if (url.pathname === '/') {
    if (!fs.existsSync(path.join(PREMIUM_DIR, 'index.html'))) {
      return void res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end('Ofis hələ qurulmayıb: cd premium-app && npm run build');
    }
    return serveFile(res, PREMIUM_DIR, 'index.html');
  }
  if (url.pathname.startsWith('/portal/')) return servePortal(res, url.pathname, (id) => projects.find((p) => p.id === id && !p.error));
  if (url.pathname.startsWith('/assets/')) return serveFile(res, PREMIUM_DIR, decodeURIComponent(url.pathname));
  if (url.pathname.startsWith('/models/')) return serveFile(res, designModels(), decodeURIComponent(url.pathname.slice('/models/'.length)));
  res.writeHead(404).end();
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`✖ ${PORT} portu məşğuldur. Başqa port: MY_OFFICE_PORT=4801 npm start`);
  else console.error('✖', e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`✓ Ofis açıqdır: http://${HOST}:${PORT}`);
  for (const p of projects) console.log(p.error ? `  ⚠ ${p.error}` : `  • ${p.room ?? p.id}  (${p.id})  →  ${p.path}`);
  if (!projects.length) console.log('  Hələ layihə yoxdur. Qoşmaq üçün: npm run connect -- <ad> /yol/layihe --room "Otaq adı"');
});
