// Task panel, a worker's task history, permission and question cards.
// Independent of the view: talks to people only through person.attachCard() and person.say().
//
// Each worker has their own panel: click the Boss → the Boss's chat, click an agent → the task goes straight to that agent.
// A worker can have several chats (list at the top of the panel): "＋ New chat" does not delete the old one.

import { markdownEl } from './markdown.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const keyOf = (project, agent) => `${project}:${agent || 'main'}`;
const OFFICE = 'office'; // the Boss's "project" (server/office.mjs OFFICE_ID)
// a worker can have several chats (each with its own Claude session): "project:agent#chat"
const convKey = (project, agent, conv) => `${keyOf(project, agent)}#${conv}`;
const clock = (t) => new Date(t).toLocaleString('en-US', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
// message time (like in the Claude app): today only the time, older messages also show the date; full date on hover
const msgTime = (t) => {
  if (!t) return null;
  const d = new Date(t);
  const p2 = (n) => String(n).padStart(2, '0');
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const now = new Date();
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = d.toDateString() === now.toDateString() ? ''
    : d.toDateString() === yest.toDateString() ? 'yesterday '
    : `${p2(d.getDate())}.${p2(d.getMonth() + 1)}${d.getFullYear() !== now.getFullYear() ? `.${d.getFullYear()}` : ''} `;
  const e = el('time', 'tp-time', `${day}${hm}`);
  e.dateTime = d.toISOString();
  e.title = d.toLocaleString('en-US', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return e;
};
// a teammate's request or reply (server/main.mjs → deliver, onReply): not your message, so the chat shows only its first line
const MATE = /^(?:💬 (.+?) replied|🙋 (.+?)): (.*)(?:\n+([\s\S]*))?$/;
const mateOf = (m) => {
  const x = m.role === 'user' && !m.relay && MATE.exec(m.text ?? '');
  return x ? { m, reply: !!x[1], name: x[1] ?? x[2], title: x[3], body: x[4] ?? '' } : null;
};
const withTime = (li, t) => { const e = msgTime(t); if (e) li.append(e); return li; };

async function api(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-ui': '1' },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

// ---------- notification sound ----------
// No file needed: a short "ding-dong" with WebAudio. The browser only allows sound after the user has interacted
// with the page, so the AudioContext is opened on the first click/key press.
let audio = null;
const unlockAudio = () => {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* no sound */ }
};
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, unlockAudio, { capture: true, passive: true });

function chime(kind) {
  if (!audio || audio.state !== 'running') return;
  // Nobody works until you answer, so both are loud and easy to tell apart:
  // question: three rising bell notes; permission: a "knock-knock" low pair, then a high note
  const notes = kind === 'question'
    ? [[784, 0], [988, 0.15], [1318.5, 0.3]]
    : [[523, 0], [523, 0.14], [1046.5, 0.34]];
  const t0 = audio.currentTime + 0.01;
  notes.flatMap(([f, at]) => [[f, at, 0.3], [f * 2, at, 0.08]]).forEach(([f, at, volume]) => { // each note + its octave
    const t = t0 + at;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = f;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.55);
  });
}

export function createTaskUI({ findPerson, onAsks, onHelpers, onUnread }) {
  const chats = {};       // "project:agent#chat" → messages
  const states = {};      // "project:agent#chat" → { conv, title, created, t, running, hasSession, mode }
  const asks = new Map(); // id → { req, cards: [] }
  let history = [];       // tasks of all workers
  let open = null;        // { project, agent, conv } (no conv: no chat yet, the first message opens one)
  // A task the Boss hands off as a sub-agent runs in the sender's session, not in the worker's own chat.
  // If the worker has no chat of their own, the panel shows the chat of their latest such task (any of them via Tasks → "View chat").
  let viewTask = null;    // handed-off task shown in the Chat tab (history id)
  const logs = {};        // history id → { stamp, at, loading, found, messages, error }
  let tab = 'chat';

  const ui = {
    panel: $('taskPanel'), room: $('tpRoom'), state: $('tpState'), close: $('tpClose'),
    mode: $('tpMode'), reset: $('tpReset'), stop: $('tpStop'), fast: $('tpFast'),
    asks: $('tpAsks'), chat: $('tpChat'), history: $('tpHistory'), histCount: $('tpHistCount'),
    form: $('tpForm'), input: $('tpInput'), send: $('tpSend'),
    tabs: [...document.querySelectorAll('.tp-tabs button')],
    convs: $('tpConvs'),
  };

  // ---------- panel width ----------
  // Drag the left edge to change the width (it is remembered). The ⤢ button toggles wide/narrow.
  // If you haven't picked a width yourself, the panel widens on its own when a reply arrives, for easier reading.
  const NARROW = 380, WIDE = 680, MIN = 320;
  const WIDTH_KEY = 'office-panel-width';
  const maxWidth = () => Math.max(MIN, window.innerWidth - 32);
  const savedWidth = () => { try { return Number(localStorage.getItem(WIDTH_KEY)) || null; } catch { return null; } };
  function setWidth(w, remember) {
    const px = Math.round(Math.min(Math.max(w, MIN), maxWidth()));
    ui.panel.style.width = `${px}px`;
    if (remember) try { localStorage.setItem(WIDTH_KEY, String(px)); } catch {}
  }
  const width = () => ui.panel.getBoundingClientRect().width || NARROW;
  if (savedWidth()) setWidth(savedWidth(), false);

  const grip = el('div', 'tp-grip');
  grip.title = 'Drag to resize the panel (double-click: wide/narrow)';
  ui.panel.append(grip);
  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const right = ui.panel.getBoundingClientRect().right;
    ui.panel.classList.add('resizing');
    const move = (ev) => setWidth(right - ev.clientX, true);
    const up = () => { ui.panel.classList.remove('resizing'); grip.removeEventListener('pointermove', move); grip.removeEventListener('pointerup', up); };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  });
  const toggleWide = () => setWidth(width() < WIDE - 20 ? WIDE : NARROW, true);
  grip.addEventListener('dblclick', toggleWide);
  const widen = el('button', 'tp-icon tp-widen', '⤢');
  widen.type = 'button';
  widen.title = 'Widen / narrow the panel';
  widen.onclick = toggleWide;
  ui.close.before(widen);
  window.addEventListener('resize', () => { if (width() > maxWidth()) setWidth(maxWidth(), false); });

  // ChatGPT (server/providers/codex.mjs, "chatgpt/<model>") and Gemini (gemini.mjs, "gemini/<model>"): the list fills only after sign-in
  // Claude: the list Claude Code itself offers (server/providers/claude.mjs → models), so new models appear by themselves
  let aiModels = [], ais = [], claudeModels = [], modelOpts = '';
  const setAi = (r) => { ais = r.ais ?? []; aiModels = r.models ?? []; claudeModels = r.claude ?? []; modelOpts = ''; if (open) renderPanel(); };
  const loadAi = () => api('/api/ai', {}).then(setAi).catch(() => {});
  // when the “＋ Add AI…” window closes (premium-app/src/ui/OrgMap.tsx → AccountsPanel), new models appear in the list
  addEventListener('office:ai-changed', loadAi);
  const ADD_AI = '+ai';
  // AI of a worker with no chat yet: asked for when the panel opens
  const fresh = {};
  const askOwn = (project, agent) => api('/api/ai/own', { project, agent })
    .then((r) => { fresh[keyOf(project, agent)] = r; if (isOpen(project, agent) && !open.conv) renderPanel(); }).catch(() => {});
  // "claude-opus-5-5" → "Opus 5.5"
  const modelName = (id) => {
    if (id?.includes('/')) return aiModels.find((x) => x.id === id)?.name ?? id.slice(id.indexOf('/') + 1);
    const m = /claude-([a-z]+)-(\d+)(?:-(\d+))?/i.exec(id ?? '');
    return m ? `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] && m[3].length < 3 ? `.${m[3]}` : ''}` : id ? `${id[0].toUpperCase()}${id.slice(1)}` : '';
  };

  // ---------- panel ----------
  // ---------- chats ----------
  // tab order: chats that are working now come first (newest first, so they don't swap places on every message),
  // then the rest by last activity
  const convsOf = (project, agent) => Object.values(states)
    .filter((s) => s.project === project && s.agent === (agent || 'main'))
    .sort((a, b) => !!b.running - !!a.running
      || (a.running ? 0 : (b.t ?? b.created ?? 0) - (a.t ?? a.created ?? 0))
      || (b.created ?? 0) - (a.created ?? 0));
  const lastSeen = {}; // "project:agent" → last viewed chat
  function pickConv(project, agent) {
    const list = convsOf(project, agent);
    const seen = lastSeen[keyOf(project, agent)];
    if (seen && list.some((s) => s.conv === seen)) return seen;
    return [...list].sort((a, b) => (b.t ?? 0) - (a.t ?? 0))[0]?.conv;
  }
  function showConv(conv) {
    if (!open || (open.conv === conv && !viewTask)) return;
    rewinding = null;
    viewTask = null;
    open = { ...open, conv };
    if (conv) lastSeen[keyOf(open.project, open.agent)] = conv;
    renderPanel();
    if (tab === 'chat') ui.input.focus();
  }

  // ---------- finished but not looked at yet (blue dot) ----------
  // The server keeps the mark per chat and per handed-on task, so it survives a reload and is the same on every open page.
  const unreadConvs = (project, agent) => convsOf(project, agent).filter((s) => s.unread && !isBusy(s));
  const unreadTasks = (project, agent) => delegated(project, agent).filter((h) => h.unread && h.status !== 'running');
  // the newest thing this worker finished and you have not seen: { conv } or { task }
  function newestUnread(project, agent) {
    const s = unreadConvs(project, agent).sort((a, b) => (b.t ?? 0) - (a.t ?? 0))[0];
    const h = unreadTasks(project, agent).sort((a, b) => (b.end ?? 0) - (a.end ?? 0))[0];
    if (h && (!s || (h.end ?? 0) > (s.t ?? 0))) return { task: h.id };
    return s ? { conv: s.conv } : null;
  }
  let unreadSent = '[]';
  function reportUnread() {
    const list = [...Object.values(states).filter((s) => s.unread && !isBusy(s)), ...history.filter((h) => h.unread && h.status !== 'running')]
      .map((x) => ({ project: x.project, agent: x.agent }));
    const key = JSON.stringify(list);
    if (key === unreadSent) return;
    unreadSent = key;
    onUnread?.(list);
  }
  // Looked at = it is on screen in the open panel and the office window is in front. Checked a moment later, because opening
  // a person can pass through another chat of theirs first (openAsk, openHelper).
  let seenTimer;
  function markSeenSoon() {
    clearTimeout(seenTimer);
    seenTimer = setTimeout(() => {
      if (!open || ui.panel.hidden || document.hidden || !document.hasFocus()) return;
      const { project, agent, conv } = open;
      const task = tab === 'history' || !!taskToShow(project, agent, conv);
      if (task ? unreadTasks(project, agent).length : conv && states[convKey(project, agent, conv)]?.unread) {
        api('/api/seen', { project, agent, ...(task ? {} : { conv }) }).catch(() => {}); // not marked: tried again on the next render
      }
    }, 300);
  }
  addEventListener('focus', markSeenSoon);
  document.addEventListener('visibilitychange', markSeenSoon);

  function openPanel(project, agent = 'main', conv) {
    // you clicked the person: what they finished and you have not seen opens first
    const news = !conv && !isOpen(project, agent) ? newestUnread(project, agent) : null;
    conv ??= news?.conv;
    conv ??= (isOpen(project, agent) && open.conv) || pickConv(project, agent);
    if (!isOpen(project, agent, conv)) rewinding = null;
    if (!isOpen(project, agent)) viewTask = news?.task ?? null;
    if (news) tab = 'chat';
    open = { project, agent, conv };
    if (conv) lastSeen[keyOf(project, agent)] = conv; else askOwn(project, agent);
    ui.panel.hidden = false;
    // if you haven't picked a width: opens wide when there is a reply to read, otherwise narrow
    if (!savedWidth()) setWidth((chats[convKey(project, agent, conv)] ?? []).some((m) => m.role === 'assistant') ? WIDE : NARROW, false);
    renderPanel();
    if (tab === 'chat') ui.input.focus();
  }
  ui.close.onclick = () => { ui.panel.hidden = true; open = null; };
  for (const b of ui.tabs) b.onclick = () => { tab = b.dataset.tab; renderPanel(); };

  // ---------- images ----------
  // You can paste an image/file (Cmd+V), drag and drop it onto the panel, or pick it with 📎.
  // Large images are shrunk in the browser to fit Claude's limit. Other files (PDF, text, archives...)
  // go as they are: the server writes them to .runtime/uploads/ (never into the project) and tells Claude the path.
  const MAX_IMAGES = 6;
  const MAX_FILES = 10;
  const MAX_FILE_BYTES = 15 * 1024 * 1024;
  let attached = []; // image: { media_type, data, thumb } · file: { file: true, name, size, data }
  const strip = el('div', 'tp-attach');
  strip.hidden = true;
  ui.form.before(strip);

  // ---------- input box height ----------
  // Drag the line above the box: up makes it taller, down makes it shorter (remembered). Double-click: default size.
  const INPUT_KEY = 'office-input-height';
  const inputGrip = el('div', 'tp-input-grip');
  inputGrip.title = 'Drag to resize the input box (double-click: default size)';
  strip.before(inputGrip);
  const maxInput = () => Math.max(80, Math.round(ui.panel.getBoundingClientRect().height * 0.6));
  function setInputHeight(h, remember) {
    if (h == null) { ui.input.style.height = ''; try { localStorage.removeItem(INPUT_KEY); } catch {} return; }
    const px = Math.round(Math.min(Math.max(h, 44), maxInput()));
    ui.input.style.height = `${px}px`;
    if (remember) try { localStorage.setItem(INPUT_KEY, String(px)); } catch {}
  }
  try { const h = Number(localStorage.getItem(INPUT_KEY)); if (h) setInputHeight(h, false); } catch {}
  inputGrip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    inputGrip.setPointerCapture(e.pointerId);
    const y0 = e.clientY, h0 = ui.input.getBoundingClientRect().height;
    ui.panel.classList.add('resizing-input');
    const move = (ev) => setInputHeight(h0 + (y0 - ev.clientY), true);
    const up = () => { ui.panel.classList.remove('resizing-input'); inputGrip.removeEventListener('pointermove', move); inputGrip.removeEventListener('pointerup', up); };
    inputGrip.addEventListener('pointermove', move);
    inputGrip.addEventListener('pointerup', up);
  });
  inputGrip.addEventListener('dblclick', () => setInputHeight(null));
  const picker = el('input');
  picker.type = 'file';
  picker.multiple = true;
  picker.hidden = true;
  const clip = el('button', 'tp-clip', '📎');
  clip.type = 'button';
  clip.title = 'Attach a file or image (drag and drop or Cmd+V also work)';
  clip.onclick = () => picker.click();
  ui.form.prepend(clip, picker);
  picker.onchange = () => { addFiles([...picker.files]); picker.value = ''; };

  const loadImage = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open the image')); };
    img.src = url;
  });
  const toBase64 = (blob) => new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.readAsDataURL(blob);
  });
  function drawn(img, maxSide) {
    const k = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = cv.getContext('2d');
    g.fillStyle = '#fff'; // so a transparent PNG doesn't turn black as JPEG
    g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    return cv;
  }
  const canvasBlob = (cv, type, q) => new Promise((resolve) => cv.toBlob(resolve, type, q));

  async function prepare(file) {
    const img = await loadImage(file);
    const OK = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
    const side = Math.max(img.naturalWidth, img.naturalHeight);
    let blob = file, type = file.type;
    if (!OK.includes(type) || file.size > 3_500_000 || side > 2000) {
      const cv = drawn(img, 1600);
      type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
      blob = await canvasBlob(cv, type, 0.9);
      if (blob.size > 3_500_000) { type = 'image/jpeg'; blob = await canvasBlob(cv, type, 0.85); }
    }
    const thumb = drawn(img, 240).toDataURL('image/jpeg', 0.7);
    return { media_type: type, data: await toBase64(blob), thumb };
  }

  const count = (isFile) => attached.filter((a) => !!a.file === isFile).length;
  async function asFile(f) {
    if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name}: file is too large (max 15 MB)`);
    return { file: true, name: f.name || 'file', size: f.size, data: await toBase64(f) };
  }
  async function addFiles(files) {
    for (const f of files) {
      try {
        // an image that won't open as an image (e.g. HEIC) goes as a regular file
        let item = null;
        if (f.type.startsWith('image/') && count(false) < MAX_IMAGES) item = await prepare(f).catch(() => null);
        if (!item) {
          if (count(true) >= MAX_FILES) { flash(`You can attach up to ${MAX_FILES} files`); break; }
          item = await asFile(f);
        }
        attached.push(item);
      } catch (err) { flash(err.message); }
    }
    renderAttached();
    ui.input.focus();
  }
  const sizeText = (n) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
  function renderAttached() {
    strip.hidden = !attached.length;
    strip.replaceChildren(...attached.map((a, i) => {
      const box = el('div', a.file ? 'tp-attach-item tp-attach-file' : 'tp-attach-item');
      let im;
      if (a.file) {
        im = el('span', 'tp-file-chip');
        im.append(el('span', 'tp-file-icon', /\.pdf$/i.test(a.name) ? '📄' : '📎'), el('span', 'tp-file-name', a.name), el('span', 'tp-file-size', sizeText(a.size)));
        im.title = a.name;
      } else {
        im = el('img');
        im.src = a.thumb;
      }
      const x = el('button', null, '×');
      x.type = 'button';
      x.title = 'Remove';
      x.onclick = () => { attached.splice(i, 1); renderAttached(); };
      box.append(im, x);
      return box;
    }));
  }
  ui.input.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData?.items ?? [])].filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  });
  ui.panel.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
    e.preventDefault();
    ui.panel.classList.add('tp-drop');
  });
  ui.panel.addEventListener('dragleave', (e) => { if (!ui.panel.contains(e.relatedTarget)) ui.panel.classList.remove('tp-drop'); });
  ui.panel.addEventListener('drop', (e) => {
    ui.panel.classList.remove('tp-drop');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    addFiles(files);
  });

  // ---------- drafts ----------
  // Each chat (and handed-off task) has its own input box: when you switch to another chat, the text you typed
  // and the images you attached stay here and are put back when you return.
  const drafts = new Map(); // key → { text, images }
  let draftFor = null;      // which chat's draft is in the input box now
  const draftKey = () => {
    if (!open) return null;
    const task = taskToShow(open.project, open.agent, open.conv);
    return task ? `task:${task.id}` : convKey(open.project, open.agent, open.conv ?? '');
  };
  function syncDraft() {
    const k = draftKey();
    if (!k || k === draftFor) return;
    if (draftFor) {
      if (ui.input.value || attached.length) drafts.set(draftFor, { text: ui.input.value, images: attached });
      else drafts.delete(draftFor);
    }
    const d = drafts.get(k);
    ui.input.value = d?.text ?? '';
    attached = d?.images ?? [];
    renderAttached();
    draftFor = k;
  }
  // sent: that chat's draft is cleared (if you switched to another chat meanwhile, its text is left alone)
  function clearDraft(k) {
    drafts.delete(k);
    if (draftFor !== k) return;
    ui.input.value = '';
    attached = [];
    renderAttached();
  }

  let sending = false;
  // what is attached, as the server takes it
  const attachments = () => {
    const images = attached.filter((a) => !a.file);
    const files = attached.filter((a) => a.file).map(({ name, data }) => ({ name, data }));
    return { ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) };
  };
  ui.form.onsubmit = async (e) => {
    e.preventDefault();
    const prompt = ui.input.value.trim();
    if ((!prompt && !attached.length) || !open || sending) return;
    syncDraft();
    const sentKey = draftFor;
    sending = true;
    stick = true; // you wrote it: the chat scrolls down
    try {
      // a handed-off task's chat is shown: the message goes to that chat (the worker picks up where it left off)
      const task = taskToShow(open.project, open.agent, open.conv);
      if (task) {
        await api('/api/task-log/send', { id: task.id, prompt, ...attachments() });
        clearDraft(sentKey);
        if (logs[task.id]) logs[task.id].at = 0; // refresh the chat right away
        renderPanel();
        return;
      }
      const target = { ...open };
      const r = await api('/api/task', { ...target, prompt, mode: ui.mode.value, ...attachments() });
      // first message: the server opened a chat (or took the worker's latest chat) — the panel switches to it
      if (!target.conv && r.conv && isOpen(target.project, target.agent) && !open.conv) showConv(r.conv);
      viewTask = null; // your message goes to the worker's own chat: show that
      clearDraft(sentKey);
      tab = 'chat';
    } catch (err) { flash(err.message); } finally { sending = false; }
  };
  // Claude's next-message suggestion (like in Claude Code): a grey placeholder in the empty input, Tab (or →) types it in
  const suggestionNow = () => {
    if (!open?.conv || taskToShow(open.project, open.agent, open.conv)) return '';
    const st = states[convKey(open.project, open.agent, open.conv)] ?? {};
    return !(st.turn ?? st.running) && st.suggestion ? st.suggestion : '';
  };
  ui.input.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ui.form.requestSubmit(); return; }
    if ((e.key === 'Tab' || e.key === 'ArrowRight') && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !ui.input.value) {
      const s = suggestionNow();
      if (!s) return;
      e.preventDefault();
      ui.input.value = s;
      ui.input.setSelectionRange(s.length, s.length);
      ui.input.dispatchEvent(new Event('input', { bubbles: true })); // update the draft and the height
    }
  };
  // ■ Stop: only cuts the current reply — helpers running in the background (e.g. the lead's backend helper) keep going.
  // If there is no reply and only helpers are running, the button stops them.
  ui.stop.onclick = () => {
    if (!open?.conv) return;
    const name = findPerson(open.project, open.agent)?.name ?? '';
    const st = states[convKey(open.project, open.agent, open.conv)] ?? {};
    const helpers = st.helpers ?? [];
    const turn = st.turn ?? st.running;
    const unread = (chats[convKey(open.project, open.agent, open.conv)] ?? []).filter((m) => m.steer === 'pending').length + (st.queued ?? 0);
    const text = turn
      ? `Stop ${name}'s current reply?${unread ? ' Messages Claude hasn\'t read yet will be canceled.' : ''}${helpers.length ? `\n\nHelpers running in the background (${helperNames(helpers)}) will keep working.` : ''}\n\nThe chat is not deleted, you can write again later to continue.`
      : `Stop ${name}'s background helpers (${helperNames(helpers)})?\n\nTheir unfinished work stays on disk.`;
    if (!confirm(text)) return;
    api('/api/stop', open).catch((e) => flash(e.message));
  };
  // a reply is being written or helpers are running. After a reply the process stays open for a few seconds more: that is not work
  const isBusy = (st) => !!st.running && ((st.turn ?? true) || !!st.helpers?.length);
  const helperName = (h) => (h.agent && findPerson(open?.project, h.agent)?.name) || h.agent || (h.type === 'local_bash' ? 'terminal command' : 'helper');
  const helperNames = (list) => list.map(helperName).join(', ');
  // the helper's entry in the task list (its chat is opened through it)
  const helperTask = (h) => history.findLast((i) => i.source !== 'user' && (i.id === h.toolUseId || i.agentId === h.id));
  async function stopHelper(h) {
    if (!open?.conv) return;
    if (!confirm(`Stop this background helper?\n\n${helperName(h)}: ${h.description}\n\nIts unfinished work stays on disk.`)) return;
    try { await api('/api/stop-helper', { ...open, task: h.id }); } catch (e) { flash(e.message); }
  }
  // helpers running in the background (top of the panel, each with its own ■ button)
  const helpersBox = el('div', 'tp-helpers');
  helpersBox.hidden = true;
  ui.asks.before(helpersBox);
  function renderHelpers(helpers) {
    helpersBox.hidden = !helpers.length;
    helpersBox.replaceChildren(...helpers.map((h) => {
      const row = el('div', 'tp-helper');
      row.append(el('i', 'tp-conv-dot'), el('b', null, helperName(h)), el('span', null, h.description));
      const x = el('button', 'tp-helper-stop', '■');
      x.type = 'button';
      x.title = 'Stop this helper';
      x.onclick = (e) => { e.stopPropagation(); stopHelper(h); };
      row.append(x);
      if (helperTask(h)) {
        row.classList.add('open');
        row.title = 'Show its chat';
        row.onclick = () => { viewTask = helperTask(h).id; tab = 'chat'; renderPanel(); };
      }
      return row;
    }));
  }

  // new chat: old ones are not deleted, they stay in the list at the top
  ui.reset.onclick = async () => {
    if (!open) return;
    const target = { project: open.project, agent: open.agent };
    try {
      const r = await api('/api/conv/new', { ...target, mode: ui.mode.value });
      if (r.conv && isOpen(target.project, target.agent)) { tab = 'chat'; showConv(r.conv); }
    } catch (e) { flash(e.message); }
  };
  async function removeConv(st) {
    const name = findPerson(st.project, st.agent)?.name ?? '';
    if (!confirm(`Delete the chat “${st.title || 'New chat'}” with ${name}?\n\nClaude will no longer remember it (files are not touched). This can't be undone.`)) return;
    try { await api('/api/conv/delete', { project: st.project, agent: st.agent, conv: st.conv }); } catch (e) { flash(e.message); }
  }
  // When to ask: every chat has its own mode (the server keeps it). The list shows the open chat's mode, and a pick
  // is only for that chat: it goes with the next message there. Before 2026-12-27 one pick was shown for everyone and
  // went to whichever worker got the next message.
  const modePicks = {}; // "project:agent#chat" → picked, not sent yet
  const openKey = () => convKey(open.project, open.agent, open.conv);
  ui.mode.title = 'When this worker should ask you. Only for this chat';
  ui.mode.onchange = async () => {
    if (!open) return;
    const target = { ...open }, key = openKey(), mode = ui.mode.value;
    modePicks[key] = mode; // no chat yet: goes with the first message
    if (!target.conv) return;
    try { await api('/api/conv/mode', { project: target.project, agent: target.agent, conv: target.conv, mode }); } catch (e) { flash(e.message); }
  };
  function renderMode(st) {
    if (modePicks[openKey()] === st.mode) delete modePicks[openKey()];
    ui.mode.value = modePicks[openKey()] ?? st.mode ?? 'default';
  }

  // chat model: the worker's own model (agent file) or one picked for this chat (Fable, Opus...) — applies from the next message
  const modelSel = el('select', 'tp-model');
  modelSel.title = 'Model for this chat (the first one is the worker\'s own model) — applies from the next message';
  modelSel.style.flex = '0 1 auto';
  ui.mode.after(modelSel);
  function renderModelSel(st, locked) {
    // model name only ("Opus 5.5"): the first option is the worker's own model, that name is not repeated in the list
    const own = st.ownModel ? modelName(st.ownModel) : 'Default';
    const list = claudeModels.map((m) => [m.id, m.name]).filter(([id, name]) => name !== own || id === st.pick);
    // a picked model that Claude Code no longer lists stays visible
    if (st.pick?.startsWith('claude-') && !list.some(([id]) => id === st.pick)) list.unshift([st.pick, modelName(st.pick)]);
    const boss = open?.project === OFFICE;
    const sig = `${own}|${list.map(([id]) => id).join()}|${ais.map((a) => a.signedIn).join()}|${aiModels.length}|${boss}|${st.pick ?? ''}`;
    if (sig !== modelOpts) {
      modelOpts = sig;
      const first = el('option', null, own);
      first.value = '';
      first.title = 'The worker\'s own model';
      const opt = ([id, name]) => { const o = el('option', null, name); o.value = id; return o; };
      const group = (title, items) => { const g = document.createElement('optgroup'); g.label = title; g.append(...items.map(opt)); return g; };
      const other = (a) => aiModels.filter((x) => x.group === a.name && (x.name !== own || x.id === st.pick)).map((x) => [x.id, x.name]);
      modelSel.replaceChildren(first, group('Claude', list),
        ...ais.filter((a) => other(a).length).map((a) => group(a.name, other(a))), opt([ADD_AI, '＋ Add AI…']));
    }
    if (document.activeElement !== modelSel) modelSel.value = st.pick ?? '';
    modelSel.disabled = locked;
  }
  modelSel.onchange = async () => {
    if (!open) return;
    const target = { project: open.project, agent: open.agent };
    if (modelSel.value === ADD_AI) { modelOpts = ''; renderPanel(); modelSel.blur(); dispatchEvent(new Event('office:add-ai')); return; }
    try {
      const r = await api('/api/conv/model', { ...target, conv: open.conv, model: modelSel.value || null });
      if (r.conv && isOpen(target.project, target.agent) && r.conv !== open.conv) showConv(r.conv);
    } catch (e) { flash(e.message); renderPanel(); }
    modelSel.blur();
  };

  // chat effort (low…max): the first option is the worker's own (Map) — applies from the next message
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const effortSel = el('select', 'tp-model tp-effort');
  effortSel.title = 'Effort for this chat: how hard the AI thinks before answering (the first one is the worker\'s own) — applies from the next message';
  effortSel.style.flex = '0 0 auto';
  modelSel.after(effortSel);
  let effortOpts = '';
  function renderEffortSel(st, locked) {
    const own = st.ownEffort || 'default';
    if (own !== effortOpts) {
      effortOpts = own;
      const first = el('option', null, `${own}`);
      first.value = '';
      first.title = 'The worker\'s own effort';
      effortSel.replaceChildren(first, ...EFFORTS.filter((e) => e !== own).map((e) => { const o = el('option', null, e); o.value = e; return o; }));
    }
    if (document.activeElement !== effortSel) effortSel.value = st.effortPick && st.effortPick !== own ? st.effortPick : '';
    effortSel.disabled = locked;
    effortSel.hidden = st.caps?.effort === false;
  }
  effortSel.onchange = async () => {
    if (!open) return;
    const target = { project: open.project, agent: open.agent };
    try {
      const r = await api('/api/conv/effort', { ...target, conv: open.conv, effort: effortSel.value || null });
      if (r.conv && isOpen(target.project, target.agent) && r.conv !== open.conv) showConv(r.conv);
    } catch (e) { flash(e.message); renderPanel(); }
    effortSel.blur();
  };

  // plan usage of the chat's AI (whichever model is picked above): the icon's color shows the fullest limit,
  // a click opens each limit (5 hours, week...) with how much is used and when it resets. The engine reads it, no tokens spent.
  const usageBtn = el('button', 'tp-ibtn tp-usage');
  usageBtn.type = 'button';
  usageBtn.setAttribute('aria-label', 'Plan usage');
  usageBtn.setAttribute('aria-expanded', 'false');
  usageBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17a8 8 0 1 1 16 0"/><path d="M12 17l4-5"/></svg>';
  effortSel.after(usageBtn);
  const usageBox = el('div', 'tp-usage-box');
  usageBox.hidden = true;
  modelSel.parentElement.after(usageBox);
  let usage = null, usageModel = null, usageBusy = false;
  const aiOf = (m) => (String(m ?? '').startsWith('chatgpt/') ? 'chatgpt' : String(m ?? '').startsWith('gemini/') ? 'gemini' : 'claude');
  const usageLevel = (p) => (p >= 90 ? 'hi' : p >= 70 ? 'mid' : 'lo');
  const usageWins = () => [...(usage?.windows ?? [])].sort((a, b) => (a.label === '5 hours' ? -1 : b.label === '5 hours' ? 1 : 0));
  function resetIn(iso) {
    const m = Math.round((new Date(iso) - Date.now()) / 60000);
    if (!(m > 0)) return 'any moment';
    const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
    return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${mm}m`;
  }
  function resetAt(iso) {
    const t = new Date(iso);
    const today = t.toDateString() === new Date().toDateString();
    return t.toLocaleString([], today ? { hour: '2-digit', minute: '2-digit', hour12: false } : { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  }
  async function loadUsage(fresh) {
    if (usageBusy) return;
    const model = usageModel;
    usageBusy = true;
    usageBtn.classList.add('busy');
    let r;
    try { r = await api('/api/ai/usage', { model, fresh }); } catch (e) { r = { windows: [], note: e.message }; }
    usage = { ...r, for: aiOf(model), got: Date.now() };
    usageBusy = false;
    usageBtn.classList.remove('busy');
    renderUsage();
  }
  // st: the open chat's state (renderPanel); without it, the last one is redrawn
  function renderUsage(st) {
    if (st) usageModel = st.pick || st.ownModel || null;
    const stale = !usage || usage.for !== aiOf(usageModel) || Date.now() - usage.got > 60_000;
    if (stale && !usageBusy) { loadUsage(false); }
    const wins = stale && usage?.for !== aiOf(usageModel) ? [] : usageWins();
    const top = wins.length ? Math.max(...wins.map((w) => w.used)) : null;
    usageBtn.className = `tp-ibtn tp-usage${top == null ? '' : ` ${usageLevel(top)}`}${usageBusy ? ' busy' : ''}`;
    usageBtn.title = wins.length
      ? `${usage.ai} usage: ${wins.map((w) => `${w.label} ${w.used}%`).join(' · ')} — click for reset times`
      : `${usage?.ai ?? 'AI'} usage${usage?.note ? `: ${usage.note}` : ''}`;
    if (usageBox.hidden) return;
    const head = el('div', 'tp-u-head');
    head.append(el('b', null, usage?.ai ?? '…'), el('small', null, usage?.plan ? `plan: ${usage.plan}` : ''));
    const again = el('button', 'tp-u-again', usageBusy ? '…' : '↻');
    again.type = 'button';
    again.title = 'Check again';
    again.onclick = () => loadUsage(true);
    head.append(again);
    const rows = wins.map((w) => {
      const row = el('div', `tp-u-row ${usageLevel(w.used)}`);
      const bar = el('i');
      const fill = el('s');
      fill.style.width = `${Math.min(100, Math.max(0, w.used))}%`;
      bar.append(fill);
      row.append(el('span', null, w.label), bar, el('em', null, `${w.used}%`),
        el('small', null, w.resetsAt ? `resets in ${resetIn(w.resetsAt)} · ${resetAt(w.resetsAt)}` : 'not started yet: counts from your next message'));
      return row;
    });
    const note = usage && !wins.length ? [el('p', 'tp-u-note', usage.note ?? (usageBusy ? 'Checking…' : 'No limits reported'))] : !usage ? [el('p', 'tp-u-note', 'Checking…')] : [];
    usageBox.replaceChildren(head, ...rows, ...note);
  }
  usageBtn.onclick = () => {
    usageBox.hidden = !usageBox.hidden;
    usageBtn.setAttribute('aria-expanded', String(!usageBox.hidden));
    if (!usageBox.hidden && usage && Date.now() - usage.got > 10_000) loadUsage(true);
    renderUsage();
  };

  // ⚡ fast mode (like /fast in Claude Code): per chat; right away in a running chat, otherwise from the next message
  const FAST_WHY = {
    free: 'not on the free plan', preference: 'turned off by your organization', extra_usage_disabled: 'extra usage is turned off on the account',
    network_error: 'network error', model_not_allowed: 'not available for this model', not_first_party: 'not available on this provider',
    disabled_by_env: 'turned off by an environment variable', sdk_opt_in_required: 'not enabled in the Agent SDK', pending: 'checking…', unknown: 'unknown reason',
  };
  let fastBusy = false; // request in flight: a second click must not flip the state back
  // the model the chat's next message goes to; Claude's own model list says which models have fast mode (no list yet: null)
  const fastModel = (st) => {
    const byId = (id) => id && claudeModels.find((x) => x.id === id.replace(/\[.*\]$/, ''));
    return claudeModels.some((x) => x.fast) ? byId(st.pick || st.ownModel) ?? byId(st.model) ?? null : null;
  };
  const noFast = (st) => { const m = fastModel(st); return !!m && !m.fast; }; // this model has no fast mode
  // task: viewing a handed-off task — it has no chat of its own, the open chat's ⚡ doesn't apply to it
  function renderFast(st, task) {
    if (!ui.fast) return;
    // the model has no fast mode: the button is off and disabled; the choice is kept for a model that has it
    const model = fastModel(st), noModel = !task && noFast(st);
    const on = !task && !noModel && !!st.fast;
    ui.fast.hidden = tab !== 'chat' || st.caps?.fast === false; // ⚡ belongs to a chat, not to the Tasks list
    ui.fast.setAttribute('aria-pressed', String(on));
    ui.fast.disabled = task || noModel || fastBusy;
    // turned on, but Claude says "not working": the button is dimmed, the reason is in the title
    // (sdk_opt_in_required — a stale answer from before ⚡ was turned on, refreshed on the next message)
    const blocked = on && (!!st.fastNote || (st.fastState && st.fastState !== 'on' && st.fastWhy !== 'sdk_opt_in_required'));
    const why = st.fastState === 'cooldown' ? 'short pause due to limits (comes back on its own)'
      : st.fastState !== 'on' && st.fastWhy ? FAST_WHY[st.fastWhy] ?? st.fastWhy
      : st.fastNote ?? (model ? 'unknown reason' : FAST_WHY.model_not_allowed); // off without a reason: the model doesn't have it
    ui.fast.classList.toggle('warn', !!blocked);
    ui.fast.title = task ? 'Fast mode is turned on per chat. This is a handed-off task'
      : noModel ? `Fast mode is not available for ${model.name}${st.fast ? '. It turns on again when you pick a model that has it' : ''}`
      : !on ? 'Fast mode: off in this chat — click for faster replies (costs more)'
      : blocked ? `Fast mode is on, but not working: ${why}`
      : `Fast mode: on in this chat only${st.fastState === 'on' ? '' : ' — from the next message'} (click to turn off)`;
  }
  if (ui.fast) ui.fast.onclick = async () => {
    if (!open || fastBusy) return;
    const target = { project: open.project, agent: open.agent };
    const st = (open.conv && states[convKey(open.project, open.agent, open.conv)]) || {};
    fastBusy = ui.fast.disabled = true;
    try {
      const r = await api('/api/conv/fast', { ...target, conv: open.conv, on: !st.fast });
      if (r.conv && isOpen(target.project, target.agent) && r.conv !== open.conv) showConv(r.conv);
    } catch (e) { flash(e.message); } finally { fastBusy = false; renderPanel(); }
  };

  // ---------- chat scrolling ----------
  let chatView = null, stick = false; // stick: scroll down on the next render (you sent a message)
  const atBottom = () => ui.chat.scrollHeight - ui.chat.scrollTop - ui.chat.clientHeight < 60;
  const jump = el('button', 'tp-jump', '↓ New message');
  jump.type = 'button';
  jump.hidden = true;
  ui.panel.append(jump);
  function showJump() {
    jump.style.top = `${ui.chat.offsetTop + ui.chat.clientHeight - 40}px`;
    jump.hidden = false;
  }
  jump.onclick = () => { ui.chat.scrollTo({ top: ui.chat.scrollHeight, behavior: 'smooth' }); jump.hidden = true; };
  ui.chat.addEventListener('scroll', () => { if (!jump.hidden && atBottom()) jump.hidden = true; });

  function flash(text, kind = 'error') {
    const m = el('li', `tp-msg ${kind}`, text);
    ui.chat.append(m);
    m.scrollIntoView({ block: 'end' });
  }

  const sourceLabel = (item) => {
    if (item.source === 'user') return 'From you';
    const giver = findPerson(item.project, item.source);
    return item.source === 'main' ? `From ${giver?.name ?? 'Boss'}` : `From ${giver?.name ?? item.source}`;
  };
  const STATUS = { running: 'Working', done: 'Done', error: 'Error', stopped: 'Stopped' };
  // a message written while work is in progress
  const STEER = { pending: '⏳ sent · will read it on the next step', seen: '✓ read', cancelled: '✕ not read · stopped' };

  // chat list (like in Claude): each chat is its own tab, ● next to running ones
  let tabsOf = null, tabsOn = null; // whose tabs are shown, and which one was selected
  function renderConvs(project, agent, conv) {
    const list = convsOf(project, agent);
    const scrolled = ui.convs.scrollLeft;
    ui.convs.hidden = !list.length || (list.length === 1 && list[0].conv === conv && !(viewTask && list[0].unread));
    ui.convs.replaceChildren(...list.map((s) => {
      const b = el('button', `tp-conv${s.conv === conv ? ' on' : ''}${isBusy(s) ? ' running' : s.unread ? ' unread' : ''}`);
      b.type = 'button';
      b.title = `${s.title || 'New chat'}${isBusy(s) ? ' — working' : ''}${s.fast && !noFast(s) ? ' — ⚡ fast mode' : ''}${s.t ? ` · ${clock(s.t)}` : ''}`;
      if (isBusy(s)) b.append(el('i', 'tp-conv-dot'));
      else if (s.unread) { b.append(el('i', 'tp-conv-dot')); b.title += ' — finished, not opened yet'; }
      // this chat has a question/permission waiting for an answer
      const waiting = [...asks.values()].filter(({ req }) => req.project === project && req.conv === s.conv && askOwner(req) === s.agent);
      if (waiting.length) {
        b.classList.add('asking');
        b.append(el('i', 'tp-conv-ask', waiting.some(({ req }) => req.kind === 'question') ? '?' : '!'));
        b.title += ` — ${waiting.length} waiting for an answer`;
      }
      b.append(el('span', null, s.title || 'New chat'));
      if (s.fast && !noFast(s)) b.append(el('span', null, '⚡')); // fast mode is on in this very chat
      if (s.conv === conv && !s.running) {
        const x = el('span', 'tp-conv-x', '✕');
        x.title = 'Delete this chat';
        x.onclick = (e) => { e.stopPropagation(); removeConv(s); };
        b.append(x);
      }
      b.onclick = () => showConv(s.conv);
      return b;
    }));
    // another worker's panel: from the start of the row, where the working chats are. Another chat picked: show its tab.
    // Otherwise the row stays where you scrolled it.
    const who = keyOf(project, agent);
    ui.convs.scrollLeft = who === tabsOf ? scrolled : 0;
    if (who === tabsOf && conv !== tabsOn) ui.convs.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    tabsOf = who;
    tabsOn = conv;
  }

  // ---------- changed files (like in Claude) ----------
  // When a reply ends: "N files changed +a −b"; click a file → the change (diff). Open files stay open on refresh.
  const openDiffs = new Set();
  function changesCard(m) {
    const files = m.files ?? [];
    const li = el('li', 'tp-msg changes');
    const added = files.reduce((n, f) => n + f.added, 0);
    const removed = files.reduce((n, f) => n + f.removed, 0);
    const head = el('div', 'tp-changes-head');
    head.append(el('span', null, `📝 ${files.length} ${files.length === 1 ? 'file' : 'files'} changed`), el('span', 'tp-add', `+${added}`), el('span', 'tp-del', `−${removed}`));
    li.append(head);
    for (const f of files) {
      const id = `${m.t}:${f.path}`;
      const d = el('details', 'tp-file');
      d.open = openDiffs.has(id);
      d.ontoggle = () => { if (d.open) openDiffs.add(id); else openDiffs.delete(id); };
      const sum = el('summary');
      const slash = f.path.lastIndexOf('/');
      sum.append(el('span', 'tp-file-dir', slash >= 0 ? f.path.slice(0, slash + 1) : ''), el('b', null, f.path.slice(slash + 1)));
      if (f.created) sum.append(el('span', 'tp-file-new', 'new'));
      sum.append(el('span', 'tp-add', `+${f.added}`), el('span', 'tp-del', `−${f.removed}`));
      sum.title = f.path;
      d.append(sum);
      const pre = el('div', 'tp-diff');
      for (const [k, t] of f.rows ?? []) {
        const row = el('div', k === '+' ? 'add' : k === '-' ? 'del' : k === '…' ? 'gap' : 'ctx');
        row.append(el('i', null, k === '…' ? '⋯' : k), el('span', null, t));
        pre.append(row);
      }
      if (f.truncated) pre.append(el('div', 'gap', '… the rest is not shown (too large)'));
      if (!f.rows?.length && !f.truncated) pre.append(el('div', 'gap', 'Can\'t show the change'));
      d.append(pre);
      li.append(d);
    }
    return li;
  }

  // ---------- handed-off task's chat ----------
  const delegated = (project, agent) => history.filter((h) => h.project === project && h.agent === agent && h.source !== 'user');
  function taskToShow(project, agent, conv) {
    if (viewTask) return history.find((h) => h.id === viewTask) ?? null;
    return conv ? null : delegated(project, agent).at(-1) ?? null;
  }
  function loadLog(h) {
    const stamp = `${h.status}:${h.end ?? ''}`;
    const cur = logs[h.id];
    if (cur?.loading) return cur;
    // a finished task doesn't change; a running task's chat is refreshed at most once every 5 seconds
    if (cur && cur.stamp === stamp && (h.status !== 'running' || Date.now() - cur.at < 5000)) return cur;
    logs[h.id] = { ...cur, stamp, loading: true };
    const before = JSON.stringify([cur?.messages ?? null, cur?.pending ?? null]);
    api('/api/task-log', { id: h.id })
      .then((r) => { logs[h.id] = { stamp, at: Date.now(), found: r.found, messages: r.messages ?? [], pending: r.pending ?? [], model: r.model, modelGuess: r.modelGuess, effort: r.effort }; })
      .catch((e) => { logs[h.id] = { ...cur, stamp, at: Date.now(), loading: false, error: e.message }; })
      // re-render only if the chat (or model) changed (so the page doesn't jump while you read)
      .finally(() => { if (open && (JSON.stringify([logs[h.id].messages ?? null, logs[h.id].pending ?? null]) !== before || logs[h.id].model !== cur?.model || logs[h.id].error)) renderPanel(); });
    return logs[h.id];
  }
  // if a running task's chat is open, fetch new messages
  setInterval(() => {
    if (!open || ui.panel.hidden || tab !== 'chat') return;
    const h = taskToShow(open.project, open.agent, open.conv);
    if (h?.status === 'running') loadLog(h);
  }, 5000);
  function taskLogItems(h, person, conv) {
    const log = loadLog(h);
    const giver = h.source === 'main' ? 'Boss' : (findPerson(h.project, h.source)?.name ?? h.source);
    const name = person?.name ?? h.agent;
    const head = el('li', 'tp-log-head');
    const top = el('div', 'tp-task-head');
    top.append(el('span', 'tp-task-src', sourceLabel(h)), el('span', `tp-task-st ${h.status}`, STATUS[h.status] ?? h.status), el('time', null, clock(h.t)));
    head.append(top, el('div', 'tp-task-title', h.title));
    head.append(el('small', null, `${h.source === h.agent ? `${name} started this helper from their own chat. What you write below goes to the helper` : `${giver} handed this task to ${name} from their own chat. What you write below goes to this chat (through ${giver}) — ${name} will pick up where it left off`}. For a separate chat, use “＋ New chat”.`));
    if (viewTask) {
      const back = el('button', 'tp-log-back', conv ? '← Back to chat' : '← Latest task');
      back.type = 'button';
      back.onclick = () => { viewTask = null; renderPanel(); };
      head.append(back);
    }
    const items = [head];
    const msgs = log.messages ?? [];
    if (log.error) items.push(el('li', 'tp-msg error', log.error));
    else if (log.loading && !log.messages) items.push(el('li', 'tp-empty', 'Loading chat…'));
    else if (!log.found) {
      if (h.prompt) { const li = el('li', 'tp-msg user'); li.append(el('b', null, giver), el('div', null, h.prompt)); items.push(li); }
      items.push(el('li', 'tp-empty', 'Full chat text not found (Claude has no transcript file).'));
    }
    for (const m of msgs) {
      if (m.role === 'tools') {
        const li = el('li', 'tp-msg tools');
        const d = el('details');
        d.append(el('summary', null, `🔧 ${m.tools.length} ${m.tools.length === 1 ? 'step' : 'steps'}`));
        for (const t of m.tools) d.append(el('div', null, t));
        li.append(d);
        items.push(li);
      } else if (m.role === 'assistant') {
        const li = el('li', 'tp-msg assistant');
        li.append(el('b', null, name), markdownEl(m.text));
        items.push(withTime(li, m.t));
      } else if (m.role === 'user') {
        const li = el('li', 'tp-msg user');
        li.append(el('b', null, m.you ? 'You' : giver), el('div', null, m.text));
        items.push(withTime(li, m.t));
      } else items.push(withTime(el('li', 'tp-msg error', `⚠ ${m.text}`), m.t));
    }
    // messages you wrote that haven't reached the worker yet (the sender delivers them on the next step)
    for (const r of log.pending ?? []) {
      const li = el('li', 'tp-msg user');
      li.append(el('b', null, 'You'), el('div', null, r.text), el('small', 'tp-queued tp-steer-pending', `⏳ sent · ${name} will read it on the next step`));
      items.push(li);
    }
    // if the reason isn't in the transcript (e.g. the process crashed), show the result from history
    if (h.status === 'error' && h.result && !msgs.some((m) => m.role === 'error')) items.push(el('li', 'tp-msg error', `⚠ ${h.result}`));
    if (h.status === 'running') items.push(el('li', 'tp-empty', `● ${name} is working…`));
    return items;
  }

  // ---------- teammates' messages: one line, a click opens the text ----------
  const openMates = new Set(); // what you opened stays open when the chat is drawn again
  // messages in a row become one line
  function foldMates(list) {
    const out = [];
    for (const m of list) {
      const x = mateOf(m);
      if (!x) out.push(m);
      else if (out.at(-1)?.mates) out.at(-1).mates.push(x);
      else out.push({ mates: [x] });
    }
    return out;
  }
  function foldable(id, label, cls, fill, force) {
    const d = el('details', cls);
    d.append(el('summary', null, label));
    let filled = false;
    const show = () => { if (!filled) { filled = true; fill(d); } };
    if (force || openMates.has(id)) { d.open = true; show(); }
    d.ontoggle = () => { if (d.open) { openMates.add(id); show(); } else openMates.delete(id); };
    return d;
  }
  function matesItem(mates, key, st) {
    const li = el('li', 'tp-msg tp-mates');
    const asked = (x) => !!x.m.uuid && rewinding?.uuid === x.m.uuid;
    const one = (x) => foldable(`${key}|${x.m.t}|${x.title}`, x.reply ? `💬 ${x.name} replied: ${x.title}` : `🙋 ${x.name} asked: ${x.title}`, 'tp-mate', (d) => {
      const box = el('div', 'tp-mate-body');
      box.append(markdownEl(x.body || '(no text)'));
      withTime(box, x.m.t);
      if (x.m.uuid && !x.m.steer) box.append(asked(x) ? rewindCard(x.m, st) : rewindActions(x.m));
      d.append(box);
    }, asked(x));
    if (mates.length === 1) li.append(one(mates[0]));
    else {
      const names = [...new Set(mates.map((x) => x.name))].join(', ');
      const what = mates.every((x) => x.reply) ? 'replies' : mates.some((x) => x.reply) ? 'messages' : 'requests';
      li.append(foldable(`${key}|${mates[0].m.t}|group`, `💬 ${mates.length} ${what}: ${names}`, 'tp-mate-group', (d) => d.append(...mates.map(one)), mates.some(asked)));
    }
    // one that has not reached the worker (or never did) says so without opening it
    const late = mates.find((x) => x.m.queued || (x.m.steer && x.m.steer !== 'seen'))?.m;
    if (late) li.append(el('small', `tp-queued${late.steer ? ` tp-steer-${late.steer}` : ''}`, late.steer ? STEER[late.steer] ?? '' : '⏳ sent after the work finished'));
    return li;
  }

  function renderPanel() {
    if (!open) return;
    syncDraft(); // you switched chats: the input box shows that chat's draft
    const { project, agent, conv } = open;
    const key = convKey(project, agent, conv);
    const person = findPerson(project, agent);
    const st = (conv && states[key]) || (!conv && fresh[keyOf(project, agent)]) || {};
    const isLead = agent === 'main';
    renderConvs(project, agent, conv);

    ui.room.textContent = `${person?.name ?? agent} · ${person?.role ?? ''}`;
    // if a handed-off task is shown, the model comes from its chat (from the transcript, otherwise from the sender's session)
    const shownLog = taskToShow(project, agent, conv);
    const lg = shownLog ? logs[shownLog.id] : null;
    const mInfo = lg?.model ? { model: lg.model, effort: lg.effort, guess: lg.modelGuess } : st.model ? { model: st.model, effort: st.effort } : null;
    const model = mInfo ? ` · ${modelName(mInfo.model)}${mInfo.effort ? ` (${mInfo.effort})` : ''}` : '';
    renderModelSel(st, !!shownLog); // a handed-off task's model comes from the sender's session, it can't be changed here
    renderEffortSel(st, !!shownLog);
    renderMode(st);
    renderUsage(st);
    const others = convsOf(project, agent).filter((s) => s.conv !== conv && isBusy(s)).length;
    const turn = st.turn ?? st.running; // older servers have no "turn"
    const helpers = st.helpers ?? [];
    renderHelpers(helpers);
    const now = turn ? '● working' : isBusy(st) ? `● helpers working (${helpers.length})` : st.hasSession ? 'chat in progress' : 'ready';
    // context: tokens re-read on every step; when it reaches compactAt the chat is compacted automatically
    const k = (n) => `${Math.round(n / 1000)}k`;
    const full = st.ctx && st.compactAt ? st.ctx / st.compactAt : 0;
    const ctx = st.ctx ? ` · ${full >= 0.8 ? '⚠ ' : ''}context ${k(st.ctx)}${st.compactAt ? `/${k(st.compactAt)}` : ''}` : '';
    ui.state.textContent = `${person?.roomName ?? project} — ${now}${others ? ` · ${others} other ${others === 1 ? 'chat' : 'chats'} working` : ''}${model}${ctx}`;
    ui.state.title = [mInfo ? `Model: ${mInfo.model}${mInfo.effort ? `, effort: ${mInfo.effort}` : ''}${mInfo.guess ? ' (inherited from the session that gave the task)' : ''}` : '',
      st.ctx ? `Context: ${st.ctx.toLocaleString()} tokens — the whole chat is re-read on every step.${st.compactAt ? ` Window ${k(st.compactAt)}: at ~${k(st.compactAt - 33000)} the chat is compacted automatically.` : ''} Opening a new chat for a new task is cheapest.` : ''].filter(Boolean).join('\n');
    ui.state.className = isBusy(st) ? 'running' : '';
    ui.stop.hidden = !isBusy(st);
    // icon button: no text, the explanation is in the title
    ui.stop.title = turn || !helpers.length
      ? `Stop — cuts the current reply${helpers.length ? '; background helpers keep working' : ''}`
      : 'Stop helpers — stops the helpers running in the background';
    ui.stop.setAttribute('aria-label', turn || !helpers.length ? 'Stop' : 'Stop helpers');
    renderFast(st, !!shownLog);
    ui.send.disabled = false; // a message written while working goes to Claude right away, it reads it on the next step
    ui.send.textContent = 'Send';
    const shownTask = taskToShow(project, agent, conv);
    const suggestion = suggestionNow();
    ui.input.classList.toggle('tp-suggest', !!suggestion);
    ui.input.placeholder = suggestion
      ? `${suggestion}   ⇥ Tab`
      : shownTask
      ? `Write to ${person?.name ?? agent} — goes to this task's chat and picks up where it left off (Enter: send)`
      : turn
      ? `${person?.name ?? ''} is working. Your message arrives right away and is read on the next step (e.g. “stop”, “do it another way”).`
      : isBusy(st)
        ? `${person?.name ?? ''}'s helpers are working in the background. Your message goes right away.`
      : isLead
        ? 'Write a task for the Boss — they will split the work among agents (Enter: send)'
        : `Write a task for ${person?.name ?? agent} (${agent}) — it goes straight to them (Enter: send)`;

    for (const b of ui.tabs) {
      b.classList.toggle('on', b.dataset.tab === tab);
      b.classList.toggle('unread', b.dataset.tab === 'history' && unreadTasks(project, agent).length > 0);
    }
    markSeenSoon();
    ui.chat.hidden = tab !== 'chat';
    ui.history.hidden = tab !== 'history';

    // chat (or a handed-off task's chat)
    const prevTop = ui.chat.scrollTop, prevHeight = ui.chat.scrollHeight;
    const wasAtBottom = atBottom();
    const shown = taskToShow(project, agent, conv);
    if (shown) ui.chat.replaceChildren(...taskLogItems(shown, person, conv));
    else ui.chat.replaceChildren(...foldMates(chats[key] ?? []).map((m) => {
      if (m.mates) return matesItem(m.mates, key, st);
      if (m.role === 'changes') return changesCard(m);
      // a message you wrote to another worker (sub-agent) passes through this session but isn't for this worker: shown as a small note
      if (m.relay) {
        const li = el('li', 'tp-msg note tp-relay');
        li.textContent = `↪ Your message to ${m.relay} was delivered: “${m.text.length > 120 ? `${m.text.slice(0, 120)}…` : m.text}”`;
        if (m.relayAgent) {
          li.title = `Open ${m.relay}'s panel`;
          li.onclick = () => openPanel(project, m.relayAgent);
        }
        return li;
      }
      const li = el('li', `tp-msg ${m.role}`);
      if (m.role === 'assistant') li.append(el('b', null, person?.name ?? 'Boss'), markdownEl(m.text));
      else {
        if (m.images?.length) {
          const row = el('div', 'tp-imgs');
          for (const src of m.images) {
            if (!src) { row.append(el('span', 'tp-img-missing', '🖼')); continue; }
            const im = el('img');
            im.src = src;
            row.append(im);
          }
          li.append(row);
        }
        if (m.text) li.append(el('div', null, m.text));
      }
      withTime(li, m.t);
      if (m.queued) li.append(el('small', 'tp-queued', '⏳ sent after the work finished'));
      if (m.steer) li.append(el('small', `tp-queued tp-steer-${m.steer}`, STEER[m.steer] ?? ''));
      // a message read during a reply isn't a separate message in the Claude session: you can't rewind to it
      if (m.role === 'user' && m.uuid && !m.steer) {
        // also shown while the worker is working: on click the card warns that rewinding will stop the work
        if (rewinding?.uuid === m.uuid) li.append(rewindCard(m, st));
        else li.append(rewindActions(m));
      }
      return li;
    }));
    // teammates' answers that wait for the others (server/tasks.mjs → giveReplies)
    if (!shown && st.held) ui.chat.append(el('li', 'tp-msg note', `⏳ ${[...new Set(st.held.names)].join(', ')} replied${st.held.waiting.length ? ` · waiting for ${[...new Set(st.held.waiting)].join(', ')}` : ''}. ${person?.name ?? agent} gets the replies together; a message from you delivers them now.`));
    if (!ui.chat.children.length) ui.chat.append(el('li', 'tp-empty', isLead
      ? 'No chat yet. Write a task and the Boss will split it among the agents.'
      : `No chat yet. Your task will go straight to ${person?.name ?? agent}.`));
    // If you scrolled up to read old messages, a new reply doesn't move the view (only "↓ New message" appears).
    // Auto-scroll to the bottom only when: the chat was just opened, you were already at the bottom, or you sent a message.
    const view = `${tab}|${shown ? `t:${shown.id}` : key}`;
    const grew = ui.chat.scrollHeight > prevHeight + 4;
    if (tab === 'chat') {
      if (rewinding) ui.chat.querySelector('.tp-rewind-card')?.scrollIntoView({ block: 'nearest' });
      else if (view !== chatView || stick || wasAtBottom) { ui.chat.scrollTop = ui.chat.scrollHeight; jump.hidden = true; }
      else {
        ui.chat.scrollTop = prevTop;
        if (grew) showJump();
      }
    }
    chatView = view;
    if (grew) stick = false;

    // tasks (newest on top). Your messages are grouped by chat: one chat — one card
    // (like in Claude; "New chat" makes a new card). Handed-off tasks stay separate.
    const own = history.filter((h) => h.project === project && h.agent === agent);
    const chatsBySession = new Map();
    for (const h of own) {
      if (h.source !== 'user') continue;
      const k = h.session || h.id;
      if (!chatsBySession.has(k)) chatsBySession.set(k, []);
      chatsBySession.get(k).push(h);
    }
    {
    const mine = project === OFFICE ? rehberItems() : [
      ...own.filter((h) => h.source !== 'user').map((h) => ({ t: h.t, h })),
      ...[...chatsBySession.values()].map((msgs) => ({ t: msgs.at(-1).t, msgs })),
    ].sort((a, b) => (b.t ?? 0) - (a.t ?? 0));
    ui.histCount.textContent = mine.length ? `(${mine.length})` : '';
    ui.history.replaceChildren(...mine.map(({ h, msgs, st }) => st ? convCard(st) : msgs ? chatCard(msgs, project, agent) : taskCard(h)));
    if (!mine.length) ui.history.append(el('li', 'tp-empty', 'No tasks yet.'));
    }

    // requests: shown only in the chat where they were asked (other chats' buttons get a ❓ badge).
    // If a helper (sub-agent) asked: both in the sender's chat and when viewing the helper's handed-off task.
    ui.asks.replaceChildren();
    for (const a of asks.values()) {
      const { req } = a;
      if (req.project !== project) continue;
      const owner = askOwner(req);
      const here = owner === agent ? req.conv === conv && !shown : req.agent === agent && !!shown;
      if (here) ui.asks.append(buildCard(a, 'panel'));
    }
  }

  // one of your chats: heading — the chat's name (or the first message), all messages inside
  function chatCard(msgs, project, agent) {
    const last = msgs.at(-1);
    // status — from your last message (an earlier message still "running" is an old, unfinished record)
    const status = last.status;
    const sess = last.session ?? msgs.find((m) => m.session)?.session;
    const conv = convsOf(project, agent).find((s) => sess && (s.session === sess || s.fromSession === sess));
    const li = el('li', `tp-task ${status}`);
    const head = el('div', 'tp-task-head');
    head.append(el('span', 'tp-task-src', 'From you'), el('span', `tp-task-st ${status}`, STATUS[status] ?? status), el('time', null, clock(last.t)));
    // if it has no tab in the office (old, from the terminal, forked): the server opens a copy of the session as a new tab
    const openIt = conv ? () => { tab = 'chat'; if (open?.conv === conv.conv && !viewTask) renderPanel(); else showConv(conv.conv); }
      : sess ? () => openSession(project, agent, sess, conv?.title || msgs[0].title) : null;
    li.append(head, el('div', 'tp-task-title', conv?.title || msgs[0].title));
    if (msgs.length > 1) li.append(el('div', 'tp-task-count', `${msgs.length} messages`));
    const details = el('div', 'tp-task-details');
    details.append(el('div', 'tp-task-label', 'Messages'));
    for (const m of msgs) {
      const row = el('div', 'tp-task-msg');
      row.append(el('time', null, clock(m.t)), el('span', null, m.title));
      details.append(row);
    }
    if (last.result) details.append(el('div', 'tp-task-label', 'Last reply'), markdownEl(last.result, 'tp-task-text'));
    li.append(details);
    return cardClicks(li, head, openIt, 'Opens the chat — you can pick up where you left off');
  }

  // click the card — opens the chat (like in Claude); ▾ — shows what's inside the card
  function cardClicks(li, head, openIt, hint) {
    const details = li.querySelector('.tp-task-details');
    if (details?.children.length) {
      const more = el('button', 'tp-task-more', '▾');
      more.type = 'button';
      more.title = 'Details';
      more.onclick = (e) => { e.stopPropagation(); li.classList.toggle('open'); };
      head.append(more);
    }
    if (openIt) {
      li.classList.add('clickable');
      li.title = hint;
      li.onclick = (e) => { if (!e.target.closest('a, button, summary, .tp-task-details')) openIt(); };
    } else if (details?.children.length) {
      li.classList.add('expandable');
      li.onclick = () => li.classList.toggle('open');
    }
    return li;
  }

  // handed-off task: if finished — as the worker's own chat (separate tab), if running — a view of its live chat
  let opening = null;
  async function openTask(h) {
    if (!open || opening) return;
    const target = { project: open.project, agent: open.agent };
    const ready = Object.values(states).find((s) => s.fromTask === h.id && s.project === target.project && s.agent === target.agent);
    tab = 'chat';
    if (ready) return showConv(ready.conv);
    if (h.status === 'running') { viewTask = h.id; renderPanel(); return; }
    opening = h.id;
    try {
      const r = await api('/api/task-log/open', { id: h.id });
      if (r.conv && isOpen(target.project, target.agent)) {
        if (!states[convKey(target.project, target.agent, r.conv)]) states[convKey(target.project, target.agent, r.conv)] = { project: target.project, agent: target.agent, conv: r.conv, title: h.title, fromTask: h.id };
        showConv(r.conv);
      }
    } catch (e) {
      // transcript not found etc.: old behavior — view the task's chat
      viewTask = h.id;
      renderPanel();
      flash(e.message);
    } finally { opening = null; }
  }

  async function openSession(project, agent, session, title) {
    if (opening) return;
    opening = session;
    try {
      const r = await api('/api/session/open', { project, agent, session, title });
      if (r.conv && isOpen(project, agent)) {
        const k = convKey(project, agent, r.conv);
        if (!states[k]) states[k] = { project, agent, conv: r.conv, title, fromSession: session };
        tab = 'chat';
        showConv(r.conv);
      }
    } catch (e) { tab = 'chat'; renderPanel(); flash(e.message); } finally { opening = null; }
  }

  // the Boss's tasks: not in history since it has no hook — built from its chats and
  // the task chats it sent to workers. The first prefix must match server/main.mjs; the second is
  // the old Azerbaijani one, still found in chats saved before the office was in English.
  const REHBER_PREFIXES = ['📄 Task from the Boss:', '📄 Rəhbərdən tapşırıq:'];
  const rehberPrefix = (text) => REHBER_PREFIXES.find((p) => text?.startsWith(p));
  function rehberItems() {
    const out = [];
    for (const st of Object.values(states)) {
      const msgs = chats[convKey(st.project, st.agent, st.conv)] ?? [];
      if (!msgs.length) continue;
      if (st.project === OFFICE && st.agent === 'main') out.push({ t: st.t ?? msgs.at(-1).t, st });
      else if (rehberPrefix(msgs.find((m) => m.role === 'user')?.text)) out.push({ t: st.t ?? msgs.at(-1).t, st });
    }
    return out.sort((a, b) => (b.t ?? 0) - (a.t ?? 0));
  }
  function convCard(st) {
    const msgs = chats[convKey(st.project, st.agent, st.conv)] ?? [];
    const mineToo = st.project === OFFICE;
    const person = findPerson(st.project, st.agent);
    const lastReal = [...msgs].reverse().find((m) => m.role === 'assistant' || m.role === 'error');
    const status = st.running ? 'running' : lastReal?.role === 'error' ? 'error' : lastReal ? 'done' : 'running';
    const li = el('li', `tp-task ${status}`);
    const head = el('div', 'tp-task-head');
    head.append(el('span', 'tp-task-src', mineToo ? 'From you' : `→ ${person?.name ?? st.agent}${person?.roomName ? ` · ${person.roomName}` : ''}`),
      el('span', `tp-task-st ${status}`, STATUS[status] ?? status), el('time', null, clock(st.t ?? msgs.at(-1)?.t)));
    const first = msgs.find((m) => m.role === 'user')?.text ?? '';
    const title = mineToo ? (st.title || first) : first.slice(rehberPrefix(first)?.length ?? 0).split('\n')[0].trim();
    li.append(head, el('div', 'tp-task-title', title || 'Chat'));
    const details = el('div', 'tp-task-details');
    if (lastReal) details.append(el('div', 'tp-task-label', 'Last reply'), markdownEl(lastReal.text ?? '', 'tp-task-text'));
    li.append(details);
    const openIt = () => {
      tab = 'chat';
      if (mineToo) { if (open?.conv === st.conv && !viewTask) renderPanel(); else showConv(st.conv); }
      else openPanel(st.project, st.agent, st.conv);
    };
    return cardClicks(li, head, openIt, mineToo ? 'Opens the chat' : `Opens ${person?.name ?? st.agent}'s chat for this task`);
  }

  function taskCard(h) {
    const li = el('li', `tp-task ${h.status}`);
    const head = el('div', 'tp-task-head');
    head.append(el('span', 'tp-task-src', sourceLabel(h)), el('span', `tp-task-st ${h.status}`, STATUS[h.status] ?? h.status), el('time', null, clock(h.t)));
    li.append(head, el('div', 'tp-task-title', h.title));
    const details = el('div', 'tp-task-details');
    if (h.prompt && h.prompt !== h.title) details.append(el('div', 'tp-task-label', 'Task'), el('div', 'tp-task-text', h.prompt));
    if (h.result) details.append(el('div', 'tp-task-label', 'Result'), markdownEl(h.result, 'tp-task-text'));
    if (details.children.length) li.append(details);
    const adopted = Object.values(states).find((s) => s.fromTask === h.id);
    const hint = adopted ? 'Opens this task\'s chat — what you write goes straight to the worker'
      : h.status === 'running' ? 'View the running task\'s chat (opens as a separate chat once it finishes)'
      : 'Opens as a separate chat — what you write goes straight to the worker, who picks up where it left off';
    return cardClicks(li, head, h.source === 'user' ? null : () => openTask(h), hint);
  }

  // ---------- rewind to an earlier message ----------
  // Like in Claude Code: a single "↩ Rewind here" button under the message. The chat goes back to before that message,
  // its text drops into the input box — edit it or resend it as is. First it asks
  // whether the file changes Claude made since then should also be reverted, or kept.
  let rewinding = null; // { uuid, preview, busy }

  function rewindActions(m) {
    const row = el('div', 'tp-msg-actions');
    const back = el('button', null, '↩ Rewind here');
    back.type = 'button';
    back.title = 'Rewind the chat to before this message (the message goes back to the input box so you can edit and resend it)';
    back.onclick = () => startRewind(m);
    row.append(back);
    return row;
  }

  async function startRewind(m) {
    const target = { ...open };
    rewinding = { uuid: m.uuid, preview: null, busy: false };
    renderPanel();
    let preview;
    try { preview = await api('/api/rewind/preview', { ...target, uuid: m.uuid }); } catch (e) { preview = { canRewind: false, error: e.message, files: [] }; }
    if (rewinding?.uuid !== m.uuid) return; // canceled in the meantime
    rewinding.preview = preview;
    renderPanel();
  }

  async function doRewind(m, { code, conversation }) {
    if (!open || !rewinding || rewinding.busy) return;
    rewinding.busy = true;
    renderPanel();
    try {
      const r = await api('/api/rewind', { ...open, uuid: m.uuid, code, conversation });
      rewinding = null;
      // chat rewound: the message text goes into the input box so you can edit it (or keep it) and resend
      if (conversation && r.prompt && !ui.input.value.trim()) ui.input.value = r.prompt;
      renderPanel();
      ui.input.focus();
    } catch (e) {
      rewinding = null;
      renderPanel();
      flash(e.message);
    }
  }

  function rewindCard(m, st = {}) {
    const { preview, busy } = rewinding;
    const card = el('div', 'tp-rewind-card');
    card.append(el('div', 'tp-rewind-title', 'Rewind to before this message?'));
    card.append(el('div', 'tp-rewind-text', 'The chat will go back to the point before this message: later messages will be deleted and Claude won\'t remember them. The message text will go into the input box.'));
    if (st.running || preview?.running) card.append(el('div', 'tp-rewind-text tp-rewind-warn', '⚠ The worker is busy right now: to rewind, its work (and background helpers) will be stopped.'));

    const files = preview?.files ?? [];
    if (!preview) card.append(el('div', 'tp-rewind-files muted', 'Checking file changes…'));
    else if (files.length) {
      card.append(el('div', 'tp-rewind-text', `Since this message Claude changed ${files.length} ${files.length === 1 ? 'file' : 'files'} (+${preview.insertions} −${preview.deletions}). Revert these changes too?`));
      const list = el('ul', 'tp-rewind-files');
      for (const f of files.slice(0, 6)) list.append(el('li', null, f));
      if (files.length > 6) list.append(el('li', 'muted', `and ${files.length - 6} more`));
      card.append(list);
    } else if (preview.canRewind) card.append(el('div', 'tp-rewind-files muted', 'Claude hasn\'t changed any files since this message.'));
    else card.append(el('div', 'tp-rewind-files muted', `File changes can\'t be reverted${preview.error ? `: ${preview.error}` : ''}. Only the chat will be rewound.`));
    if (files.length) card.append(el('small', 'tp-rewind-hint', 'Changes made in the terminal (Bash) are not reverted.'));

    const row = el('div', 'ask-buttons');
    const btn = (text, cls, action) => {
      const b = el('button', cls, text);
      b.type = 'button';
      b.disabled = busy || (!preview && cls !== 'no');
      b.onclick = action;
      row.append(b);
    };
    if (files.length) {
      btn('Rewind chat and code', 'yes', () => doRewind(m, { code: true, conversation: true }));
      btn('Chat only', null, () => doRewind(m, { code: false, conversation: true }));
      btn('Code only', null, () => doRewind(m, { code: true, conversation: false }));
    } else {
      btn('Rewind', 'yes', () => doRewind(m, { code: false, conversation: true }));
    }
    btn('Cancel', 'no', () => { rewinding = null; renderPanel(); });
    card.append(row);
    if (busy) card.append(el('small', 'tp-rewind-hint', st.running ? 'Stopping work and rewinding…' : 'Rewinding…'));
    return card;
  }
  ui.panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && rewinding && !rewinding.busy) { rewinding = null; renderPanel(); }
  });

  // ---------- cards ----------
  function buildCard(a, where) {
    const { req } = a;
    const person = findPerson(req.project, req.agent);
    const card = el('div', `ask-card ${req.kind} ${where}`);
    card.append(el('div', 'ask-who', `${person?.name ?? 'Boss'} asks`));

    if (req.kind === 'permission') {
      card.append(el('div', 'ask-title', req.title));
      if (req.detail) card.append(el('code', 'ask-detail', req.detail));
      const row = el('div', 'ask-buttons');
      const yes = el('button', 'yes', 'Allow');
      const no = el('button', 'no', 'Deny');
      yes.onclick = () => reply(req.id, { allow: true });
      no.onclick = () => reply(req.id, { allow: false });
      row.append(...(req.defaultToNo ? [no, yes] : [yes, no]));
      card.append(row);
      // saves a rule for the whole project: no AI asks for this again
      if (req.always) {
        const always = el('button', 'always', 'Always allow');
        always.title = `Saves the rule ${req.always} for this project`;
        always.onclick = () => reply(req.id, { allow: true, always: true });
        yes.after(always);
        const hint = el('small', 'ask-always', 'Always allow, in this project and for every AI: ');
        hint.append(el('code', null, req.always));
        card.append(hint);
      }
    } else {
      const answers = {};
      for (const q of req.questions ?? []) {
        card.append(el('div', 'ask-title', q.question));
        const opts = el('div', 'ask-options');
        const chosen = new Set();
        for (const o of q.options ?? []) {
          const b = el('button', 'opt', o.label);
          if (o.description) b.title = o.description;
          b.onclick = () => {
            if (!q.multiSelect) { chosen.clear(); opts.querySelectorAll('.opt').forEach((x) => x.classList.remove('on')); }
            if (chosen.has(o.label)) chosen.delete(o.label); else chosen.add(o.label);
            b.classList.toggle('on', chosen.has(o.label));
            answers[q.question] = [...chosen].join(', ');
          };
          opts.append(b);
        }
        const other = el('input', 'ask-other');
        other.placeholder = 'Other answer…';
        other.oninput = () => { answers[q.question] = other.value; };
        opts.append(other);
        card.append(opts);
      }
      const send = el('button', 'yes', 'Answer');
      send.onclick = () => reply(req.id, { answers });
      const row = el('div', 'ask-buttons');
      row.append(send);
      card.append(row);
    }
    a.cards.push(card);
    return card;
  }

  async function reply(id, body) {
    try { await api('/api/answer', { id, ...body }); } catch (e) { flash(e.message); }
  }

  // a small ❓/✋ badge above the asking person's head; click → their panel opens, the question card is answered there
  function attachFloating(a) {
    const { req } = a;
    const person = findPerson(req.project, req.agent);
    if (!person) return;
    const q = req.kind === 'question';
    const badge = el('button', `ask-badge ${req.kind}`, q ? '?' : '!');
    badge.type = 'button';
    badge.title = q ? `${person.name}: I have a question — answer` : `${person.name}: needs permission`;
    badge.onclick = (e) => { e.stopPropagation(); openAsk(req.id); };
    a.cards.push(badge);
    person.attachCard(badge);
  }

  // opens the chat where the request was asked (if a helper asked — the chat of whoever started it)
  function openAsk(id) {
    const req = asks.get(id)?.req;
    if (!req) return;
    findPerson(req.project, req.agent)?.open?.(); // premium office: the camera zooms in, the person is selected
    tab = 'chat';
    viewTask = null;
    openPanel(req.project, askOwner(req), req.conv);
  }
  // the left panel marks everyone who is waiting for an answer
  const reportAsks = () => onAsks?.([...asks.values()].map(({ req }) => ({ id: req.id, project: req.project, agent: req.agent, owner: askOwner(req), kind: req.kind, tool: req.tool })));

  // new request: card + a one-time "I have a question" message (+ sound). Not repeated when cards are reattached.
  function addAsk(req, { sound = true } = {}) {
    if (asks.has(req.id)) return;
    const a = { req, cards: [] };
    asks.set(req.id, a);
    attachFloating(a);
    findPerson(req.project, req.agent)?.say(req.kind === 'question' ? '❓ I have a question' : '✋ Need permission', '', 4000, { ask: req.id });
    if (sound) chime(req.kind);
    reportAsks();
    renderPanel();
  }
  function closeAsk(id) {
    const a = asks.get(id);
    if (!a) return;
    for (const c of a.cards) c.remove();
    asks.delete(id);
    reportAsks();
    renderPanel();
  }

  // owner of the chat a request belongs to. req.agent is the asker: it can be a helper working in someone else's chat.
  // Chat ids are unique, so the owner is found from the chat itself.
  function askOwner(req) {
    if (states[convKey(req.project, req.agent, req.conv)]) return req.agent;
    const s = Object.values(states).find((x) => x.project === req.project && x.conv === req.conv);
    return s?.agent ?? req.agent;
  }

  // Helpers at work right now, for the left panel (nested under their worker). Claude's own live list:
  // a helper that finishes leaves it, and its row goes away.
  let helpersSent = '[]';
  function reportHelpers() {
    const list = Object.values(states).flatMap((s) => (s.running ? [...(s.helpers ?? []), ...(s.waited ?? [])] : [])
      .filter((h) => /agent|workflow|teammate/.test(h.type ?? ''))
      .map((h) => ({ id: h.id, project: s.project, agent: s.agent, conv: s.conv, kind: h.agent ?? null, title: h.description || 'Helper', t: h.t ?? null, now: h.now ?? null })));
    const key = JSON.stringify(list);
    if (key === helpersSent) return;
    helpersSent = key;
    onHelpers?.(list);
  }
  // opens a helper's live chat in its worker's panel
  function openHelper({ project, agent, conv, id }) {
    findPerson(project, agent)?.open?.();
    openPanel(project, agent, conv);
    const s = states[convKey(project, agent, conv)];
    const h = [...(s?.helpers ?? []), ...(s?.waited ?? [])].find((x) => x.id === id);
    tab = 'chat';
    viewTask = helperTask(h ?? { id })?.id ?? null;
    renderPanel();
  }

  // no conv given: only the worker is checked
  const isOpen = (project, agent, conv) => !!open && open.project === project && open.agent === (agent || 'main')
    && (conv === undefined || open.conv === conv);

  return {
    openPanel,
    openHelper,
    openAsk,
    // adds images pasted elsewhere (e.g. the premium office's Boss box) to the open panel
    attach(files, text = '') {
      if (text && !ui.input.value.trim()) ui.input.value = text;
      return addFiles([...files]);
    },
    // when the building refreshes, people are recreated: reattach the cards
    reattach() {
      for (const a of asks.values()) {
        for (const c of a.cards) c.remove();
        a.cards = [];
        attachFloating(a);
      }
      renderPanel();
    },
    handle(msg) {
      // old server (no chat id): the worker's single chat counts as "1" — the new server migrates it the same way
      if ((msg.type === 'chat-reset' || msg.type === 'task-state') && msg.conv == null) msg.conv = '1';
      if (msg.type === 'chat' && msg.msg && msg.msg.conv == null) msg.msg.conv = '1';
      switch (msg.type) {
        // an AI's engine was updated in the background after the office started
        case 'ai-changed': loadAi(); break;
        case 'snapshot': {
          loadAi(); // on page load, and when an open page reconnects after the office restarted
          const t = msg.tasks ?? {};
          for (const [k, list] of Object.entries(t.chats ?? {})) chats[k.includes('#') ? k : `${k}#1`] = list;
          for (const s of t.states ?? []) states[convKey(s.project, s.agent, (s.conv ??= '1'))] = s;
          if (open && !open.conv) open.conv = pickConv(open.project, open.agent);
          // answered or lost while the page was disconnected: no longer waiting
          for (const id of [...asks.keys()]) if (!(t.asks ?? []).some((r) => r.id === id)) closeAsk(id);
          for (const r of t.asks ?? []) addAsk(r, { sound: false }); // no sound on page load
          history = msg.history ?? [];
          renderPanel();
          break;
        }
        case 'chat': {
          const m = msg.msg;
          (chats[convKey(m.project, m.agent, m.conv)] ??= []).push(m);
          if (m.role === 'assistant') findPerson(m.project, m.agent)?.say(`💬 ${m.text.slice(0, 140)}`, '', 7000);
          // a reply arrived: if you haven't picked a width, the panel widens for reading
          if (m.role === 'assistant' && isOpen(m.project, m.agent, m.conv) && !savedWidth() && width() < WIDE) setWidth(WIDE, false);
          if (isOpen(m.project, m.agent)) renderPanel();
          break;
        }
        case 'chat-update': {
          // state of a message written during work changed (Claude read it / it was canceled)
          const m = (chats[convKey(msg.project, msg.agent, msg.conv ?? '1')] ?? []).find((x) => x.uuid === msg.uuid);
          if (m) Object.assign(m, msg.patch);
          if (isOpen(msg.project, msg.agent)) renderPanel();
          break;
        }
        case 'chat-reset':
          // full reset or rewind to an earlier message (then the server sends the remaining messages)
          chats[convKey(msg.project, msg.agent, msg.conv)] = msg.chat ?? [];
          if (isOpen(msg.project, msg.agent, msg.conv) && rewinding && !msg.chat?.some((m) => m.uuid === rewinding.uuid) && !rewinding.busy) rewinding = null;
          renderPanel();
          break;
        case 'task-state':
          states[convKey(msg.project, msg.agent, msg.conv)] = msg;
          // the panel of a worker with no chat is open: show its first chat (e.g. a task given by the Boss)
          if (isOpen(msg.project, msg.agent) && !open.conv) open.conv = msg.conv;
          renderPanel();
          break;
        case 'conv-removed': {
          const k = convKey(msg.project, msg.agent, msg.conv);
          delete states[k];
          delete chats[k];
          if (isOpen(msg.project, msg.agent, msg.conv)) {
            rewinding = null;
            delete lastSeen[keyOf(msg.project, msg.agent)];
            open = { ...open, conv: pickConv(msg.project, msg.agent) };
          }
          renderPanel();
          break;
        }
        case 'history': {
          const i = history.findIndex((h) => h.id === msg.item.id);
          if (i >= 0) history[i] = msg.item; else history.push(msg.item);
          if (open && open.project === msg.item.project) renderPanel();
          break;
        }
        case 'ask':
          addAsk(msg.req);
          break;
        case 'ask-closed':
          closeAsk(msg.id);
          break;
      }
      if (msg.type === 'snapshot' || msg.type === 'task-state' || msg.type === 'conv-removed') reportHelpers();
      if (msg.type === 'snapshot' || msg.type === 'task-state' || msg.type === 'conv-removed' || msg.type === 'history') reportUnread();
    },
  };
}
