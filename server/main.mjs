// Local office server. Watches all connected projects at the same time.
//   POST /event   ← hook.mjs (only with the right token)
//   GET  /events  → browser (SSE: live events)
//   GET  /config  → building (rooms of all projects)
//   GET  /*       → the web/ folder and three.js
//
// Security:
//   - listens only on 127.0.0.1 (not reachable from the network)
//   - NO CORS header: other sites cannot read the events
//   - the Host header is checked: DNS rebinding attacks do not work
//   - POST /event needs the token
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { ROOT, HOST, PORT, PROJECTS, RUNTIME, WORKSPACE, ensureToken, ensureUserFiles, readLinks, UPLOADS, uploadsDir } from './lib.mjs';
import { loadProjects, composeBuilding, officeSettings } from './building.mjs';
import { createTasks } from './tasks.mjs';
import { PROVIDERS, providerOf, OTHER_AIS, otherAi, usageOf, updateEngines } from './providers/index.mjs';
import { officeMcp } from './providers/officemcp.mjs';
import { accounts, openLogin } from './providers/accounts.mjs';
import { createHistory } from './history.mjs';
import { readAgentLog, toolUseIdOf, forkAgentTranscript, readSessionChat, copySession } from './agentlog.mjs';
import { OFFICE_ID, officeProject, rehberOptions, workerOptions, agentModel, officeAgentModel, agentEffort, agentLimitFallback, officeAgentLimitFallback } from './office.mjs';
import { buildOrg } from './org.mjs';
import * as orgEdit from './orgedit.mjs';
import { watchForUpdates, checkUpdate, installUpdate } from './selfupdate.mjs';
import { VERSION } from './version.mjs';

const TOKEN = Buffer.from(ensureToken());
// The office (premium-app → web-premium) and its models (scripts/synty/premium → assets/synty/premium).
// The old simple office (/classic) was removed on 2026-11-29.
const PREMIUM_DIR = path.join(ROOT, 'web-premium');
// Design pack: office.json → "design" (default "demo"). /models/ → designs/<name>/models/.
// If the pack has no models, the scene is built from simple shapes (demo design). See: docs/DESIGN.md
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

// ---------- projects and building ----------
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
    console.log(`↻ Building updated: ${projects.map((p) => p.id).join(', ') || '(no projects)'}`);
  }, 300);
}
fs.mkdirSync(PROJECTS, { recursive: true });
// a note in a project's memory changes nothing in the building
fs.watch(PROJECTS, { recursive: true }, (_, file) => { if (!/^[^/\\]+[/\\]memory([/\\.]|$)/.test(file ?? '')) scheduleReload(); });
fs.watchFile(path.join(RUNTIME, 'links.json'), { interval: 1000 }, scheduleReload);

// which project an event belongs to: the deepest project folder that contains cwd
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

// ---------- live events ----------
const clients = new Set();
// recent events (the Activity feed) are kept on disk so they are not lost when the page or server reopens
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
  // events the office makes itself (e.g. the end of a stopped worker) also go into the task history
  broadcast: (msg) => { if (msg.type === 'event' && msg.ev.stopped) history.observe(msg.ev); broadcast(msg); },
  getProject: (id) => (id === OFFICE_ID ? officeProject() : projects.find((p) => p.id === id && !p.error)),
  storeFile: path.join(RUNTIME, 'tasks.json'),
  // default model and effort: office.json → "model", "effort" (read again on every task)
  // limitResume: when an AI hits its plan limit, wait for the reset and continue (tasks.mjs → onLimit; office settings on the Map)
  defaults: () => { const o = officeSettings(); return { model: o.model, effort: o.effort, chrome: o.chrome, limitResume: o.limitResume, askTimeout: o.askTimeoutMinutes }; },
  // the AI this worker moves to at its AI's plan limit (off unless set for the worker: Map → the worker → Edit)
  limitFallbackFor: (c) => (c.project === OFFICE_ID ? officeAgentLimitFallback(officeSettings(), c.agent) : agentLimitFallback(c.project, c.agent)),
  // the worker's own model (agents/<agent>.md → model:; "inherit" → the model in office.json). Boss: office.json → agentModels.main
  modelFor: (c) => (c.project === OFFICE_ID ? officeAgentModel(officeSettings(), c.agent) : agentModel(c.project, c.agent, officeSettings().model)),
  // the agent's own effort (picked on the Map): agents/<agent>.md → effort:, the Boss: office.json → agentEfforts
  effortFor: (c) => agentEffort(officeSettings(), c.project, c.agent),
  // a long chat is compacted automatically at a ~150k window (each step re-reads the whole context): office.json → "compactWindow"
  compactWindow: () => officeSettings().compactWindow,
  sessionOptions: (c) => (c.project === OFFICE_ID ? rehberOptions({ projects, assign: handoff })
    // a project worker can ask a teammate (usually the lead) for something: ask_teammate
    : c.agent !== 'main' ? workerOptions({ projects, from: { project: c.project, agent: c.agent, conv: c.id }, ask: handoff }) : {}),
  // ask_teammate: the worker's answer comes back to the asker's chat
  onReply: (r, { ok, stopped, text, from }) => {
    const name = r.toName ?? from.agent;
    const body = ok ? (text || '(no text in the reply)') : stopped ? 'The user stopped this request before it finished.' : 'The request ended with an error before it finished.';
    // if the asker's chat was deleted meanwhile, the answer is not lost: it goes to a new chat
    let conv = r.conv;
    try { tasks.convExists(r.project, r.agent, conv) || (conv = tasks.newConv(r.project, r.agent).conv); } catch {}
    tasks.reply(r.project, r.agent, conv, {
      name, title: r.title,
      prompt: `💬 Reply from ${name} (${from.agent}) to your request "${r.title}":\n\n${body}`,
      // web/tasks.js (MATE) folds messages with exactly this first line
      display: `💬 ${name} replied: ${r.title}\n\n${ok ? body : stopped ? 'The request was stopped.' : 'The request ended with an error.'}`,
    });
  },
  // requests from this chat that are still being walked to a teammate's desk
  carrying: (c) => [...handoffs.values()].filter((h) => h.from?.conv === c.conv && h.from.agent === c.agent && h.from.project === c.project)
    .map((h) => projects.find((x) => x.id === h.project)?.people?.find((x) => x.agent === h.agent)?.name ?? h.agent),
});
const history = createHistory({ broadcast, file: path.join(RUNTIME, 'history.json') });
// so the latest changes are not lost when the launchd service restarts (SIGTERM)
function quit(code) {
  try { tasks.flush(); history.flush(); } catch (e) { console.error(`✖ Not saved: ${e.message}`); }
  process.exit(code);
}
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => quit(0));
// server.mjs started this process: exit code 75 asks it for a fresh start; if it is gone, this process ends too
const canRestart = !!process.send;
const STARTED = Date.now(); // the page sees by this that the office has restarted
if (canRestart) process.on('disconnect', () => quit(0));
// helpers running in the background died when the office closed: so they do not stay stuck as "Working" in the history
for (const h of tasks.interruptedAtStart) {
  const id = toolUseIdOf(h.session, h.id);
  if (id) history.update(id, { status: 'stopped', result: 'The office restarted — the work was left unfinished (it is saved, you can continue it)', end: Date.now() }); // the dying process may also report it as "done" — it was actually left unfinished
}

// a task can only go to a worker in the project (the Boss "main" or an agent in project.json).
// The office's Boss ("office") is only "main".
function checkAgent(projectId, agent = 'main') {
  if (projectId === OFFICE_ID) {
    if (agent !== 'main') throw new Error('The office only has the Boss');
    return agent;
  }
  const p = projects.find((x) => x.id === projectId && !x.error);
  if (!p) throw new Error('Project not found');
  if (agent !== 'main' && !(p.people ?? []).some((x) => x.agent === agent)) throw new Error('No such worker in this project');
  return agent;
}

// ---------- the Boss's task paper ----------
// When the Boss calls assign_task, the worker's session starts at once. When a worker asks a teammate
// (ask_teammate), the asker carries the paper to the desk; on arrival the page sends /api/handoff/delivered.
// If the office is not open, it starts at once; if the page does not answer, it waits at most HANDOFF_WAIT.
const HANDOFF_WAIT = 60_000;
const handoffs = new Map(); // id → { id, project, agent, title, task, timer }
// from: { project, agent, conv } — a worker asks a teammate (ask_teammate): the asker carries the paper themselves
function handoff({ project, agent, title, task, from }) {
  if (typeof task !== 'string' || !task.trim()) throw new Error('The task is empty');
  if (agent === 'main') throw new Error('Give the task to a project worker, not to the Boss');
  checkAgent(project, agent);
  if (from && (from.project !== project || from.agent === agent)) throw new Error('Only a teammate in your own team, not yourself');
  const p = projects.find((x) => x.id === project);
  const person = p.people.find((x) => x.agent === agent);
  const h = { id: crypto.randomUUID(), project, agent, title: String(title || '').slice(0, 120) || 'Task', task: task.trim(), ...(from ? { from } : {}) };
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
  // The Boss's task does not mix into the worker's current chat (they may be busy with other work): a new chat always opens.
  // A teammate's request, though: follow-ups from the same chat go into the earlier chat (not a new task)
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
      // web/tasks.js (REHBER_PREFIXES) looks for exactly this prefix
      tasks.start(h.project, h.agent, `📄 Task from the Boss: ${h.title}\n\n${h.task}`, undefined, [], conv);
    }
  } catch (e) { console.error(`✖ Task was not given to worker ${h.project}:${h.agent}: ${e.message}`); }
}

// ---------- checks ----------
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);
// The task API starts Claude, so it only accepts requests from the office's own page:
// another site cannot send this header without CORS permission, and the Origin is checked too.
const ORIGINS = new Set([`http://${HOST}:${PORT}`, `http://localhost:${PORT}`]);
const uiRequestOk = (req) =>
  req.headers['x-office-ui'] === '1' &&
  ORIGINS.has(req.headers.origin) &&
  (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin');

function readJson(req, limit = 32_000) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > limit) { reject(new Error('Too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch (e) { reject(e); } });
  });
}
// Images pasted into a task: { media_type, data (base64), thumb (small data: URL, to show in the chat) }
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGES = 6;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // the Claude API limit for one image
function checkImages(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_IMAGES) throw new Error(`You can send at most ${MAX_IMAGES} images`);
  return list.map((img) => {
    const { media_type, data, thumb } = img ?? {};
    if (!IMAGE_TYPES.has(media_type)) throw new Error('Only PNG, JPEG, GIF and WebP images are allowed');
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) throw new Error('The image is damaged');
    if (data.length * 0.75 > MAX_IMAGE_BYTES) throw new Error('The image is too large (at most 5 MB)');
    const okThumb = typeof thumb === 'string' && thumb.length < 60_000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(thumb);
    return { media_type, data, thumb: okThumb ? thumb : null };
  });
}
// Other files attached to a task (PDF, text, archive...): { name, data (base64) }.
// The browser doesn't tell where the file is on the computer, so a copy goes to .runtime/uploads/<project>/ (never into the project)
// and its path is added to the message. A PDF also goes as a document block: chats with no tools (Boss, helper) can read it too.
const MAX_FILES = 10;
const MAX_FILE_BYTES = 15 * 1024 * 1024;
function checkFiles(list) {
  if (list == null) return [];
  if (!Array.isArray(list) || list.length > MAX_FILES) throw new Error(`You can send at most ${MAX_FILES} files`);
  return list.map((f) => {
    const { name, data } = f ?? {};
    const base = typeof name === 'string' ? path.basename(name).replace(/[\u0000-\u001f/\\:]/g, '_').slice(0, 120) : '';
    if (!base || base === '.' || base === '..') throw new Error('The file has no name');
    if (typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error(`${base}: the file is damaged`);
    const buf = Buffer.from(data, 'base64');
    if (buf.length > MAX_FILE_BYTES) throw new Error(`${base}: the file is too large (at most 15 MB)`);
    return { name: base, buf };
  });
}
const sizeText = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
// inMessage: false — only the paths can go along (a relayed message is plain text), so the PDF note is left out
function saveUploads(projectId, files, { inMessage = true } = {}) {
  if (!files.length) return { note: '', docs: [], names: '', paths: [] };
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const dir = path.join(uploadsDir(projectId), `${stamp}-${crypto.randomBytes(2).toString('hex')}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const used = new Set();
  const lines = [], docs = [];
  for (const f of files) {
    let name = f.name;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = f.name.replace(/(\.[^.]*)?$/, (ext) => `-${i}${ext}`);
    used.add(name.toLowerCase());
    const file = path.join(dir, name);
    f.path = file;
    fs.writeFileSync(file, f.buf, { mode: 0o600 });
    const pdf = /\.pdf$/i.test(name) && f.buf.subarray(0, 5).toString('latin1') === '%PDF-';
    if (pdf) docs.push({ media_type: 'application/pdf', data: f.buf.toString('base64'), thumb: null, name });
    lines.push(`- ${file} (${sizeText(f.buf.length)})${pdf && inMessage ? ' — PDF, its content is also in this message' : ''}`);
  }
  return {
    note: `[The user attached files, saved on disk — open them with Read when needed:\n${lines.join('\n')}]`,
    docs,
    names: files.map((f) => f.name).join(' · '),
    paths: files.map((f) => f.path),
  };
}
const imageFiles = (images) => images.map((im, i) => ({ name: `image-${i + 1}.${im.media_type.split('/')[1].replace('jpeg', 'jpg')}`, buf: Buffer.from(im.data, 'base64') }));
// copies older than 30 days are deleted (Claude Code keeps its own chats that long too)
function cleanUploads() {
  const old = Date.now() - 30 * 86_400_000;
  const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name)); } catch { return []; } };
  for (const dir of list(UPLOADS).flatMap(list)) {
    try { if (fs.statSync(dir).mtimeMs < old) fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}
cleanUploads();
setInterval(cleanUploads, 86_400_000).unref();
// chat id: only short, simple characters (if missing — the worker's last chat)
const convId = (v) => (typeof v === 'string' && /^[\w-]{1,40}$/.test(v) ? v : undefined);
// "+ Project": the project's folder. On a Mac a folder picker opens (the browser does not give the full path)
function pickFolder() {
  if (process.platform !== 'darwin') return Promise.resolve({ unsupported: true });
  return new Promise((resolve) => execFile('osascript', ['-e', 'POSIX path of (choose folder with prompt "Choose the project folder")'], { timeout: 600_000 },
    (err, out) => resolve(err ? (/-128/.test(String(err.message)) ? { cancelled: true } : { error: 'No folder chosen' }) : { path: String(out).trim().replace(/\/+$/, '') || '/' })));
}
const folderOf = (f) => path.resolve(String(f).trim().replace(/^~(?=\/|$)/, os.homedir()));
// connects a folder to the office: same as npm run connect (hooks and the agents shortcut)
// disconnects a project's folder: same as npm run connect -- <id> --off (the folder and its files stay)
const disconnectFolder = (id) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'scripts', 'connect.mjs'), id, '--off'], { cwd: ROOT, timeout: 60_000 },
  (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).replace(/^✖\s*/, '').trim())) : resolve())));
const connectFolder = (id, folder, room) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(ROOT, 'scripts', 'connect.mjs'), id, folder, '--room', room], { cwd: ROOT, timeout: 60_000 },
  (err, out, errOut) => (err ? reject(new Error(String(errOut || err.message).replace(/^✖\s*/, '').trim())) : resolve())));

const json = (res, code, data) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(data));

// which build of the page is served: an open page reloads itself when it changes
const pageBuild = () => { try { return fs.statSync(path.join(PREMIUM_DIR, 'index.html')).mtimeMs; } catch { return 0; } };
// goes with every message the user writes to a project worker (not shown in the chat): the language rule in the system prompt
// alone is forgotten after a few English files. A slash command goes as it is.
const LANGUAGE_NOTE = '(Office note, not written by the user: write everything you say to the user about this message, short progress notes included, in the language the user wrote it in. Files and messages to teammates stay in English.)';
const withLanguageNote = (text) => (text.startsWith('/') ? text : `${text}\n\n${LANGUAGE_NOTE}`);
const busyChats = () => tasks.snapshot().states.filter((s) => s.running).length;

async function handleApi(req, res, pathname) {
  if (req.method !== 'POST' || !uiRequestOk(req)) return json(res, 403, { error: 'Not allowed' });
  try {
    // a task can carry images (base64), so the limit is larger only here
    const b = await readJson(req, pathname === '/api/task' || pathname === '/api/task-log/send' ? 60_000_000 : pathname.startsWith('/api/org/') ? 400_000 : 32_000);
    switch (pathname) {
      case '/api/task': {
        const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
        const images = checkImages(b.images);
        const files = checkFiles(b.files);
        if (!prompt && !images.length && !files.length) return json(res, 400, { error: 'The task is empty' });
        const agent = checkAgent(b.project, b.agent);
        const up = saveUploads(b.project, files);
        // the image itself is in the message; as in Claude Code, the worker also gets its path (to put it in the project, edit it...).
        // The office's own chats have no file tools, and a slash command goes as it is
        const pics = b.project === OFFICE_ID || prompt.startsWith('/') ? [] : saveUploads(b.project, imageFiles(images)).paths;
        const withFiles = [prompt, ...pics.map((f) => `[Image: source: ${f}]`), up.note].filter(Boolean).join('\n\n');
        const sent = b.project === OFFICE_ID ? withFiles : withLanguageNote(withFiles);
        const display = [prompt, up.names && `📎 ${up.names}`].filter(Boolean).join('\n\n');
        return json(res, 200, { ok: true, ...tasks.start(b.project, agent, sent, b.mode, [...images, ...up.docs], convId(b.conv), display) });
      }
      case '/api/handoff/delivered':
        return json(res, 200, { ok: deliverId(String(b.id ?? '')) });
      case '/api/answer':
        return json(res, tasks.answer(b.id, b) ? 200 : 404, { ok: true });
      // Settings → Restart server: can this server restart itself, and how many chats are working now
      case '/api/service':
        return json(res, 200, { service: canRestart, busy: busyChats(), started: STARTED });
      case '/api/service/restart': {
        if (!canRestart) return json(res, 400, { error: 'Started without server/server.mjs: restart it there.' });
        json(res, 200, { ok: true });
        setTimeout(() => quit(75), 300); // the reply above goes out first
        return;
      }
      // the Update button: is there a new version on GitHub, and `git pull` it (the office then restarts by itself)
      case '/api/update':
        // office.json → "versionLabel": what Settings shows for an office that does not update from GitHub
        return json(res, 200, { ...(canRestart ? await checkUpdate() : { clone: false, number: VERSION, available: false, pending: false, news: [] }), label: officeSettings().versionLabel ?? null });
      case '/api/update/install':
        if (!canRestart) return json(res, 400, { error: 'Started without server/server.mjs: update it there.' });
        await installUpdate();
        return json(res, 200, { ok: true });
      case '/api/stop':
        await tasks.stop(b.project, b.agent, convId(b.conv));
        return json(res, 200, { ok: true });
      case '/api/stop-helper':
        return json(res, 200, { ok: await tasks.stopHelper(b.project, b.agent, convId(b.conv), String(b.task ?? '')) });
      // office Map: who reports to whom, rules, access, live state (built from the files every time)
      case '/api/org':
        // so it is fresh right after an edit too (the file watcher updates the building a bit later)
        if (b.fresh) projects = loadProjects();
        return json(res, 200, buildOrg({ projects, states: tasks.snapshot().states }));
      // editing from the Map: written to files (server/orgedit.mjs), the building updates itself via the projects/ watcher
      case '/api/org/agent':
        orgEdit.updateAgent(String(b.project), String(b.agent), b.patch ?? {});
        return json(res, 200, { ok: true });
      case '/api/org/agent/add':
        return json(res, 200, { ok: true, ...orgEdit.addAgent({ ...b, project: String(b.project) }) });
      case '/api/org/agent/remove':
        orgEdit.removeAgent(String(b.project), String(b.agent));
        return json(res, 200, { ok: true });
      case '/api/org/folders':
        return json(res, 200, { folders: orgEdit.listFolders(String(b.project)) });
      case '/api/org/folder/pick':
        return json(res, 200, await pickFolder());
      // folder: "new" → workspace/<id> (a new empty folder), or an existing folder on the computer; if missing, the room is made with no folder
      case '/api/org/project/add': {
        const existing = typeof b.folder === 'string' && b.folder && b.folder !== 'new' ? folderOf(b.folder) : null;
        if (existing && !fs.statSync(existing, { throwIfNoEntry: false })?.isDirectory()) return json(res, 400, { error: `Folder not found: ${existing}` });
        if (existing && (`${ROOT}${path.sep}`.startsWith(`${existing}${path.sep}`) || existing.startsWith(`${PROJECTS}${path.sep}`) || existing === os.homedir() || existing === path.parse(existing).root)) return json(res, 400, { error: 'This folder cannot be a project: choose the project\'s own folder' });
        const r = orgEdit.addProject({ id: b.id, room: b.room });
        const folder = existing ?? (b.folder === 'new' ? path.join(WORKSPACE, r.id) : null);
        if (folder) {
          if (!existing) fs.mkdirSync(folder, { recursive: true });
          await connectFolder(r.id, folder, r.room);
          projects = loadProjects();
        }
        return json(res, 200, { ok: true, ...r, ...(folder ? { folder } : {}) });
      }
      // takes a room out of the office: its folder stays on the computer, only the hooks and the agents shortcut are removed from it
      case '/api/org/project/remove': {
        const id = String(b.project);
        orgEdit.checkProjectRemovable(id);
        if (tasks.snapshot().states.some((s) => s.project === id && (s.running || s.turn))) return json(res, 409, { error: 'Someone in this room is working. Stop the work first.' });
        if (readLinks()[id]) await disconnectFolder(id);
        const r = orgEdit.removeProject(id);
        projects = loadProjects();
        return json(res, 200, { ok: true, ...r });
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
      case '/api/conv/new':
        return json(res, 200, { ok: true, ...tasks.newConv(b.project, checkAgent(b.project, b.agent), b.mode) });
      case '/api/conv/fast':
        return json(res, 200, { ok: true, ...(await tasks.setFast(b.project, checkAgent(b.project, b.agent), convId(b.conv), !!b.on)) });
      // AI list: every model list comes from its own engine — Claude Code, ChatGPT and Gemini (the last two if installed and signed in)
      case '/api/ai': {
        const claudeModels = PROVIDERS.claude.models();
        const ais = await Promise.all(OTHER_AIS.map(async (a) => {
          const installed = a.provider.installed();
          const signedIn = installed ? !!(await a.provider.account().catch(() => null)) : false;
          const models = signedIn ? await a.provider.models().catch(() => []) : [];
          return { id: a.id, name: a.name, engine: a.engine, size: a.size, connect: a.connect, installed, signedIn, models: models.map((m) => ({ ...m, group: a.name })) };
        }));
        return json(res, 200, { ais: ais.map(({ models, ...a }) => a), models: ais.flatMap((a) => a.models), claude: await claudeModels });
      }
      // which AI a worker with no chat yet will start with
      case '/api/ai/own': {
        const office = officeSettings().model;
        const agent = checkAgent(b.project, b.agent);
        const model = (b.project === OFFICE_ID ? officeAgentModel(officeSettings(), agent) : agentModel(b.project, agent, office)) ?? office ?? null;
        return json(res, 200, { ownModel: model, ownEffort: agentEffort(officeSettings(), b.project, agent) ?? officeSettings().effort ?? null, caps: providerOf(model).caps });
      }
      // the user clicked “＋ Add ChatGPT” / “＋ Add Gemini”: the engine is installed and sign-in opens in the browser
      case '/api/ai/connect': {
        const a = otherAi(b.id ?? 'chatgpt');
        if (!a) return json(res, 400, { error: 'Unknown AI' });
        return json(res, 200, { installed: true, ...(await a.provider.login()) });
      }
      // the chat's AI plan usage (5-hour / weekly limits and when they reset): the engine reads it, no tokens spent
      case '/api/ai/usage':
        return json(res, 200, await usageOf(typeof b.model === 'string' ? b.model : null, !!b.fresh));
      // AI accounts panel: which AI uses which account (local file, no token is sent)
      case '/api/ai/accounts':
        return json(res, 200, { accounts: await accounts() });
      // "Sign in / Switch account": sign-in opens in Terminal (macOS); on other systems the command is returned
      case '/api/ai/login':
        if (b.id !== 'claude' && !otherAi(b.id)) return json(res, 400, { error: 'Unknown AI' });
        return json(res, 200, await openLogin(b.id));
      case '/api/conv/model':
        return json(res, 200, { ok: true, ...tasks.setModel(b.project, checkAgent(b.project, b.agent), convId(b.conv), typeof b.model === 'string' && b.model ? b.model : null) });
      case '/api/conv/mode':
        return json(res, 200, { ok: true, ...(await tasks.setMode(b.project, checkAgent(b.project, b.agent), convId(b.conv), b.mode)) });
      case '/api/conv/effort':
        return json(res, 200, { ok: true, ...tasks.setEffort(b.project, checkAgent(b.project, b.agent), convId(b.conv), typeof b.effort === 'string' && b.effort ? b.effort : null) });
      // the user looked at a chat (conv), or at the worker's handed-on tasks (no conv): the blue dot goes away
      case '/api/seen': {
        const agent = checkAgent(b.project, b.agent), conv = convId(b.conv);
        if (conv) tasks.seen(b.project, agent, conv); else history.seen(b.project, agent);
        return json(res, 200, { ok: true });
      }
      case '/api/conv/delete':
        tasks.removeConv(b.project, b.agent, convId(b.conv));
        return json(res, 200, { ok: true });
      // going back to an earlier message in a chat (like "rewind" in Claude Code): first we show what will change
      // the chat of a task handed off as a sub-agent (shown in the panel when the worker has no chat of its own)
      case '/api/task-log': {
        const item = history.get(String(b.id ?? ''));
        if (!item || item.source === 'user') return json(res, 404, { error: 'Task not found' });
        const log = readAgentLog(item.id, item.session);
        // model: the one written in the transcript (exact); if not there yet — the agent's own "model:" field, else the delegator's session (inherited)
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
        // messages you wrote to this worker from the panel: those found in the transcript show as "You", those not delivered yet wait
        const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
        const pending = [];
        for (const r of item.relays ?? []) {
          const hit = log.messages.find((m) => m.role === 'user' && !m.you && norm(m.text) === norm(r.text) && (!m.t || m.t >= r.t - 60_000));
          if (hit) { hit.you = true; if (r.show) hit.text = r.show; }
          else if (!log.messages.some((m) => m.role === 'user' && m.t >= r.t)) pending.push(r.show ? { ...r, text: r.show } : r);
        }
        return json(res, 200, { ok: true, ...log, pending, model, modelGuess: guess, effort: officeSettings().effort ?? null });
      }
      // writing into a delegated task's chat (as in Claude): the message goes to the chat of whoever gave the task,
      // and they continue the worker with SendMessage from where it stopped in that chat
      // reopening an old chat (a card in Tasks): if it has no tab in the office (given from the terminal, deleted,
      // forked on rewind) — a copy of the session opens as a new tab and Claude continues it from where it stopped
      case '/api/session/open': {
        const agent = checkAgent(b.project, b.agent);
        const session = String(b.session ?? '');
        if (!/^[\w-]{8,}$/.test(session)) return json(res, 400, { error: 'Invalid session id' });
        const existing = tasks.convForSession(b.project, agent, session);
        if (existing) return json(res, 200, { ok: true, conv: existing });
        const log = readSessionChat(session);
        if (!log.found) return json(res, 409, { error: 'This chat\'s Claude transcript was not found on disk (deleted) — open a new chat to continue.' });
        const sessionId = crypto.randomUUID();
        if (!copySession(session, sessionId)) return json(res, 409, { error: 'Could not copy the chat' });
        const chat = [...log.messages, { role: 'note', text: '↺ Old chat reopened — your message continues it from where it stopped', t: Date.now() }];
        const title = typeof b.title === 'string' ? b.title : log.messages.find((m) => m.role === 'user')?.text;
        return json(res, 200, { ok: true, ...tasks.adoptTask(b.project, agent, { fromSession: session, title, sessionId, chat }) });
      }
      // opening a delegated (finished) task as the worker's own chat: a separate tab, when you write the worker continues directly
      case '/api/task-log/open': {
        const item = history.get(String(b.id ?? ''));
        if (!item || item.source === 'user') return json(res, 404, { error: 'Task not found' });
        const existing = tasks.convForTask(item.id);
        if (existing) return json(res, 200, { ok: true, project: item.project, agent: item.agent, conv: existing });
        if (item.status === 'running') return json(res, 409, { error: 'The task is still running — you can open it as its own chat once it finishes.' });
        const log = readAgentLog(item.id, item.session);
        const sessionId = crypto.randomUUID();
        if (!log.found || !forkAgentTranscript(item.id, item.session, sessionId)) {
          return json(res, 409, { error: 'This task\'s chat (Claude\'s transcript) was not found — write to the worker in a new chat to continue.' });
        }
        const people = projects.find((x) => x.id === item.project)?.people ?? [];
        const giver = item.source === 'main' ? 'the Boss' : (people.find((x) => x.agent === item.source)?.name ?? item.source);
        const name = people.find((x) => x.agent === item.agent)?.name ?? item.agent;
        let first = true;
        const chat = [];
        for (const m of log.messages) {
          if (m.role === 'tools') continue; // tool steps are not shown in a normal chat
          if (m.role === 'user' && first) { chat.push({ role: 'user', text: `📋 Task from ${giver}: ${m.text}`, t: m.t }); first = false; continue; }
          chat.push({ role: m.role, text: m.text, t: m.t ?? item.t });
        }
        chat.push({ role: 'note', text: `📋 Task from ${giver} opened as its own chat — your messages go straight to ${name}`, t: Date.now() });
        const note = `[Office note: this conversation started as a task that ${giver} delegated to you — you ran it as ${giver}'s sub-agent and your final report went to ${giver}. The user has now opened it in your own panel and continues it directly with you: reply to the user, not to ${giver}. Everything above is your own earlier work on it.]`;
        const r = tasks.adoptTask(item.project, item.agent, { taskId: item.id, title: item.title, sessionId, chat, note });
        return json(res, 200, { ok: true, project: item.project, agent: item.agent, ...r });
      }
      case '/api/task-log/send': {
        const item = history.get(String(b.id ?? ''));
        const prompt = typeof b.prompt === 'string' ? b.prompt.trim() : '';
        if (!item || item.source === 'user') return json(res, 404, { error: 'Task not found' });
        const images = checkImages(b.images);
        const files = checkFiles(b.files);
        if (!prompt && !images.length && !files.length) return json(res, 400, { error: 'The message is empty' });
        const owner = tasks.ownerOf(item.id);
        if (!owner) return json(res, 409, { error: 'The chat that gave this task was not found in the office (deleted) — write to the worker in a new chat.' });
        const p = projects.find((x) => x.id === item.project);
        const name = p?.people?.find((x) => x.agent === item.agent)?.name ?? item.agent;
        // the relay carries text only: images and files are saved on disk and their paths go with the message
        const up = saveUploads(item.project, [...imageFiles(images), ...files], { inMessage: false });
        const text = [prompt, up.note].filter(Boolean).join('\n\n');
        const show = [prompt, up.names && `📎 ${up.names}`].filter(Boolean).join('\n\n');
        // The sub-agent lives in the delegator's session: only the delegator's SendMessage reaches it. The delegator is just a mail carrier —
        // the message is written to the worker, the worker answers in its own panel; the delegator does not answer or comment itself.
        const wrapped = `[Office relay — not addressed to you. The user is writing directly to ${name} from ${name}'s own panel, inside the task "${item.title}". Your only job: pass the message below to ${name} word for word${up.note ? ', the attached file paths included,' : ''} with SendMessage (to: '${owner.agentId}') — do not start a new agent. Do NOT answer it, summarize it, or comment on it yourself; ${name} answers the user directly in their own panel. After sending, if you were in the middle of something, simply carry on with it; otherwise end your turn with no text. When ${name} finishes this, do not report it to the user unless it changes your own work.]\n\n${text}`;
        const r = tasks.start(owner.project, owner.agent, wrapped, undefined, [], owner.conv, show, { relay: name, relayAgent: item.agent });
        history.update(item.id, { status: 'running', end: undefined, result: undefined, relays: [...(item.relays ?? []), { text, ...(up.note ? { show } : {}), t: Date.now() }].slice(-50) });
        return json(res, 200, { ok: true, ...owner, ...r });
      }
      case '/api/rewind/preview':
        return json(res, 200, { ok: true, ...(await tasks.rewindPreview(b.project, checkAgent(b.project, b.agent), convId(b.conv), String(b.uuid ?? ''))) });
      case '/api/rewind':
        return json(res, 200, { ok: true, ...(await tasks.rewind(b.project, checkAgent(b.project, b.agent), convId(b.conv), String(b.uuid ?? ''), {
          code: !!b.code, conversation: !!b.conversation,
        })) });
      default:
        return json(res, 404, { error: 'Not found' });
    }
  } catch (e) {
    return json(res, 400, { error: e.message });
  }
}
const tokenOk = (req) => {
  const got = Buffer.from(String(req.headers['x-office-token'] || ''));
  return got.length === TOKEN.length && crypto.timingSafeEqual(got, TOKEN);
};

// ---------- static files ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.png': 'image/png', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.svg': 'image/svg+xml',
};
function serveFile(res, baseDir, rel) {
  const file = path.normalize(path.join(baseDir, rel));
  if (!file.startsWith(baseDir + path.sep)) return void res.writeHead(403).end();
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return void res.writeHead(404).end('Not found');
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'x-content-type-options': 'nosniff',
    });
    fs.createReadStream(file).pipe(res);
  });
}

// session event (a Claude hook or another provider): tied to a worker, goes to the history and the office.
// Only the office's own chats: a Claude Code session opened in the project folder in a terminal or the Claude app
// does not show up in the office (nor do chats in ChatGPT's and Gemini's own apps; all follow the same rule).
function acceptEvent(ev, fromOffice = false) {
  const project = ev && typeof ev.hook === 'string' ? projectOf(ev.cwd) : null;
  // an office chat: the session is known to the office (Claude), or the event was sent by an AI the office itself started
  const direct = project ? tasks.agentForSession(ev.session_id) ?? (fromOffice ? ev.agent_type ?? 'main' : null) : null;
  if (project && direct) {
    ev.project = project.id;
    // events of a session given directly to an agent from the office belong to that agent
    const owner = direct !== 'main' ? direct : null;
    // the session's owner: if the worker's helper sub-agent (web-fetch, Explore...) is not in the project,
    // its work is credited to this worker, not to the Boss
    if (owner) ev.owner = owner;
    if (owner && !ev.agent_type) ev.agent_type = owner;
    if (ev.hook === 'SubagentStop' && ev.agent_id) {
      // which launch ended: several helpers of one kind can be at work at once
      const launch = history.launchOf(ev.agent_id) ?? toolUseIdOf(ev.session_id, ev.agent_id);
      // Claude's own internal agent (it compacts a helper's chat) ended, not a helper: nobody finished their work
      if (!launch) return;
      ev.tool_use_id = launch;
    }
    // the worker's other chat is still running: this chat ending must not make it "Idle"
    if (ev.hook === 'Stop' && tasks.busyElsewhere(ev.session_id)) ev.busy = true;
    // so are its own helpers: the reply ended, the work did not
    if (ev.hook === 'Stop' && tasks.helpersBusy(ev.session_id)) ev.busy = true;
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
  if (!ALLOWED_HOSTS.has(req.headers.host)) return void res.writeHead(421).end('Wrong host');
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

  // office tools for AIs other than Claude (MCP over HTTP): each chat has its own secret address (providers/officemcp.mjs)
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
    res.write(`data: ${JSON.stringify({ type: 'snapshot', build: pageBuild(), config, recent: recent.slice(-150), tasks: tasks.snapshot(), history: history.list(), handoffs: [...handoffs.values()].map(publicHandoff) })}\n\n`);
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
      return void res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8' }).end('The office is not built yet: cd premium-app && npm run build');
    }
    return serveFile(res, PREMIUM_DIR, 'index.html');
  }
  if (url.pathname.startsWith('/assets/')) return serveFile(res, PREMIUM_DIR, decodeURIComponent(url.pathname));
  if (url.pathname.startsWith('/models/')) return serveFile(res, designModels(), decodeURIComponent(url.pathname.slice('/models/'.length)));
  res.writeHead(404).end();
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`✖ Port ${PORT} is busy. Another port: MY_OFFICE_PORT=4801 npm start`);
  else console.error('✖', e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(`✓ The office is open: http://${HOST}:${PORT}`);
  for (const p of projects) console.log(p.error ? `  ⚠ ${p.error}` : `  • ${p.room ?? p.id}  (${p.id})  →  ${p.path}`);
  PROVIDERS.claude.models(); // read now, so the first page gets the list at once
  if (canRestart) watchForUpdates({ busy: busyChats, restart: () => quit(75) });
  updateEngines(() => broadcast({ type: 'ai-changed' }));
  if (!projects.length) console.log('  No projects yet. To connect one: npm run connect -- <name> /path/to/project --room "Room name"');
});
