// Tapşırıq paneli, işçinin tapşırıq tarixçəsi, icazə və sual kartları.
// Görünüşdən asılı deyil: insanlarla yalnız person.attachCard() və person.say() ilə danışır.
//
// Hər işçinin öz paneli var: Rəhbərə klik → Rəhbərin söhbəti, agentə klik → tapşırıq birbaşa həmin agentə.
// İşçinin bir neçə söhbəti ola bilər (panelin yuxarısında siyahı): "＋ Yeni söhbət" köhnəni silmir.

import { markdownEl } from './markdown.js';

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const keyOf = (project, agent) => `${project}:${agent || 'main'}`;
const OFFICE = 'office'; // Rəhbərin "layihəsi" (server/office.mjs OFFICE_ID)
// bir işçinin bir neçə söhbəti ola bilər (hər birinin öz Claude sessiyası): "layihə:agent#söhbət"
const convKey = (project, agent, conv) => `${keyOf(project, agent)}#${conv}`;
const clock = (t) => new Date(t).toLocaleString('az', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
// mesajın vaxtı (Claude app-dakı kimi): bu gün yalnız saat, köhnə mesajda tarix də; üzərinə gələndə tam tarix
const msgTime = (t) => {
  if (!t) return null;
  const d = new Date(t);
  const p2 = (n) => String(n).padStart(2, '0');
  const hm = `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  const now = new Date();
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const day = d.toDateString() === now.toDateString() ? ''
    : d.toDateString() === yest.toDateString() ? 'dünən '
    : `${p2(d.getDate())}.${p2(d.getMonth() + 1)}${d.getFullYear() !== now.getFullYear() ? `.${d.getFullYear()}` : ''} `;
  const e = el('time', 'tp-time', `${day}${hm}`);
  e.dateTime = d.toISOString();
  e.title = d.toLocaleString('az', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return e;
};
const withTime = (li, t) => { const e = msgTime(t); if (e) li.append(e); return li; };

async function api(path, body) {
  const r = await fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-office-ui': '1' },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Xəta ${r.status}`);
  return data;
}

// ---------- bildiriş səsi ----------
// Fayl lazım deyil: WebAudio ilə qısa "ding-dong". Brauzer səsi yalnız istifadəçi səhifəyə toxunandan sonra
// buraxır, ona görə AudioContext ilk klikdə/düymədə açılır.
let audio = null;
const unlockAudio = () => {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* səs yoxdur */ }
};
for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, unlockAudio, { capture: true, passive: true });

function chime(kind) {
  if (!audio || audio.state !== 'running') return;
  // sual: yuxarı qalxan iki not; icazə: bir az aşağı, eyni not iki dəfə
  const notes = kind === 'question' ? [880, 1318.5] : [740, 740];
  const t0 = audio.currentTime + 0.01;
  notes.forEach((f, i) => {
    const t = t0 + i * 0.16;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = f;
    gain.gain.setValueAtTime(0.0001, t);
    gain.gain.exponentialRampToValueAtTime(0.18, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + 0.4);
  });
}

export function createTaskUI({ findPerson }) {
  const chats = {};       // "layihə:agent#söhbət" → mesajlar
  const states = {};      // "layihə:agent#söhbət" → { conv, title, created, t, running, hasSession, mode }
  const asks = new Map(); // id → { req, cards: [] }
  let history = [];       // bütün işçilərin tapşırıqları
  let open = null;        // { project, agent, conv } (conv yoxdursa: hələ söhbət yoxdur, ilk mesaj onu açır)
  // Rəhbərin sub-agent kimi ötürdüyü tapşırıq işçinin öz söhbətində deyil, ötürənin sessiyasında gedir.
  // İşçinin öz söhbəti yoxdursa, panel onun son belə tapşırığının söhbətini göstərir (Tapşırıqlar → "Söhbətə bax" ilə istənilənini).
  let viewTask = null;    // Söhbət bölməsində göstərilən ötürülmüş tapşırıq (history id)
  const logs = {};        // history id → { stamp, at, loading, found, messages, error }
  let tab = 'chat';

  const ui = {
    panel: $('taskPanel'), room: $('tpRoom'), state: $('tpState'), close: $('tpClose'),
    mode: $('tpMode'), reset: $('tpReset'), stop: $('tpStop'), fast: $('tpFast'),
    asks: $('tpAsks'), chat: $('tpChat'), history: $('tpHistory'), histCount: $('tpHistCount'),
    form: $('tpForm'), input: $('tpInput'), send: $('tpSend'),
    tabs: [...document.querySelectorAll('.tp-tabs button')],
    convs: $('tpConvs'), portal: $('tpPortal'),
  };

  // ---------- panelin eni ----------
  // Sol kənarı dartıb eni dəyişmək olar (yadda qalır). ⤢ düyməsi geniş/dar arasında keçir.
  // Siz eni özünüz seçməmisinizsə, cavab gələndə panel oxumaq üçün özü genişlənir.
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
  grip.title = 'Dartın: panelin enini dəyişin (iki klik: geniş/dar)';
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
  widen.title = 'Paneli genişləndir / daralt';
  widen.onclick = toggleWide;
  ui.close.before(widen);
  window.addEventListener('resize', () => { if (width() > maxWidth()) setWidth(maxWidth(), false); });

  // ChatGPT (server/providers/codex.mjs, "chatgpt/<model>") və Gemini (gemini.mjs, "gemini/<model>"): siyahı yalnız daxil olunanda dolur
  let aiModels = [], ais = [], modelOpts = '';
  const setAi = (r) => { ais = r.ais ?? []; aiModels = r.models ?? []; modelOpts = ''; if (open) renderPanel(); };
  api('/api/ai', {}).then(setAi).catch(() => {});
  // hələ söhbəti olmayan işçinin AI-ı: panel açılanda soruşulur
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
  // ---------- söhbətlər ----------
  const convsOf = (project, agent) => Object.values(states)
    .filter((s) => s.project === project && s.agent === (agent || 'main'))
    .sort((a, b) => (a.created ?? 0) - (b.created ?? 0));
  const lastSeen = {}; // "layihə:agent" → son baxılan söhbət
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

  function openPanel(project, agent = 'main', conv) {
    conv ??= (isOpen(project, agent) && open.conv) || pickConv(project, agent);
    if (!isOpen(project, agent, conv)) rewinding = null;
    if (!isOpen(project, agent)) viewTask = null;
    open = { project, agent, conv };
    if (conv) lastSeen[keyOf(project, agent)] = conv; else askOwn(project, agent);
    ui.panel.hidden = false;
    // eni özünüz seçməmisinizsə: oxunacaq cavab varsa geniş, yoxsa dar açılır
    if (!savedWidth()) setWidth((chats[convKey(project, agent, conv)] ?? []).some((m) => m.role === 'assistant') ? WIDE : NARROW, false);
    renderPanel();
    if (tab === 'chat') ui.input.focus();
  }
  ui.close.onclick = () => { ui.panel.hidden = true; open = null; };
  for (const b of ui.tabs) b.onclick = () => { tab = b.dataset.tab; renderPanel(); };

  // ---------- şəkillər ----------
  // Şəkli/faylı yapışdırmaq (Cmd+V), panelə sürüşdürüb atmaq və ya 📎 ilə seçmək olar.
  // Böyük şəkillər Claude-un limitinə sığsın deyə brauzerdə kiçildilir. Digər fayllar (PDF, mətn, arxiv...)
  // olduğu kimi gedir: server onları layihənin .claude/uploads/ qovluğuna yazır, yolunu Claude-a deyir.
  const MAX_IMAGES = 6;
  const MAX_FILES = 10;
  const MAX_FILE_BYTES = 15 * 1024 * 1024;
  let attached = []; // şəkil: { media_type, data, thumb } · fayl: { file: true, name, size, data }
  const strip = el('div', 'tp-attach');
  strip.hidden = true;
  ui.form.before(strip);

  // ---------- yazı qutusunun hündürlüyü ----------
  // Qutunun üstündəki xətti dartın: yuxarı — böyüyür, aşağı — kiçilir (yadda qalır). İki klik: əvvəlki ölçü.
  const INPUT_KEY = 'office-input-height';
  const inputGrip = el('div', 'tp-input-grip');
  inputGrip.title = 'Dartın: yazı qutusunu böyüdün / kiçildin (iki klik: standart ölçü)';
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
  clip.title = 'Fayl və ya şəkil əlavə et (sürüşdürüb atmaq və Cmd+V da olar)';
  clip.onclick = () => picker.click();
  ui.form.prepend(clip, picker);
  picker.onchange = () => { addFiles([...picker.files]); picker.value = ''; };

  const loadImage = (file) => new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Şəkil açılmadı')); };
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
    g.fillStyle = '#fff'; // şəffaf PNG JPEG-ə çevriləndə qara olmasın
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
    if (f.size > MAX_FILE_BYTES) throw new Error(`${f.name}: fayl çox böyükdür (ən çox 15 MB)`);
    return { file: true, name: f.name || 'fayl', size: f.size, data: await toBase64(f) };
  }
  async function addFiles(files) {
    for (const f of files) {
      try {
        // şəkil kimi açılmayan şəkil (məs. HEIC) adi fayl kimi gedir
        let item = null;
        if (f.type.startsWith('image/') && count(false) < MAX_IMAGES) item = await prepare(f).catch(() => null);
        if (!item) {
          if (count(true) >= MAX_FILES) { flash(`Ən çox ${MAX_FILES} fayl əlavə etmək olar`); break; }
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
      x.title = 'Sil';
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

  // ---------- qaralamalar ----------
  // Hər söhbətin (və ötürülmüş tapşırığın) öz yazı qutusu var: başqa söhbətə keçəndə yazdığınız mətn
  // və əlavə etdiyiniz şəkillər burada qalır, geri qayıdanda yerinə qoyulur.
  const drafts = new Map(); // açar → { text, images }
  let draftFor = null;      // yazı qutusunda indi hansı söhbətin qaralaması var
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
  // göndərildi: həmin söhbətin qaralaması silinir (bu arada başqa söhbətə keçmisinizsə, onun mətninə toxunmuruq)
  function clearDraft(k) {
    drafts.delete(k);
    if (draftFor !== k) return;
    ui.input.value = '';
    attached = [];
    renderAttached();
  }

  let portals = {}; // layihə → portalın adı
  let sending = false;
  ui.form.onsubmit = async (e) => {
    e.preventDefault();
    const prompt = ui.input.value.trim();
    if ((!prompt && !attached.length) || !open || sending) return;
    syncDraft();
    const sentKey = draftFor;
    sending = true;
    stick = true; // özünüz yazdınız: söhbət aşağı enir
    try {
      // ötürülmüş tapşırığın söhbəti göstərilir: mesaj həmin söhbətə gedir (işçi qaldığı yerdən davam edir)
      const task = taskToShow(open.project, open.agent, open.conv);
      if (task) {
        if (attached.length) throw new Error('Bu söhbətə şəkil və ya fayl göndərmək olmur — yalnız mətn. Bunun üçün “＋ Yeni söhbət” açın.');
        if (!prompt) return;
        await api('/api/task-log/send', { id: task.id, prompt });
        clearDraft(sentKey);
        if (logs[task.id]) logs[task.id].at = 0; // söhbəti dərhal yenilə
        renderPanel();
        return;
      }
      const target = { ...open };
      const images = attached.filter((a) => !a.file);
      const files = attached.filter((a) => a.file).map(({ name, data }) => ({ name, data }));
      const r = await api('/api/task', { ...target, prompt, mode: ui.mode.value, ...(images.length ? { images } : {}), ...(files.length ? { files } : {}) });
      // ilk mesaj: server söhbəti açdı (və ya işçinin son söhbətini götürdü) — panel ona keçir
      if (!target.conv && r.conv && isOpen(target.project, target.agent) && !open.conv) showConv(r.conv);
      viewTask = null; // yazdığınız mesaj işçinin öz söhbətinə gedir: onu göstəririk
      clearDraft(sentKey);
      tab = 'chat';
    } catch (err) { flash(err.message); } finally { sending = false; }
  };
  // Claude-un növbəti mesaj təklifi (Claude Code-dakı kimi): boş yazı sahəsində boz placeholder, Tab (və ya →) onu yazır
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
      ui.input.dispatchEvent(new Event('input', { bubbles: true })); // qaralama və hündürlük yenilənsin
    }
  };
  // ■ Dayandır: yalnız cari cavabı kəsir — arxa planda işləyən köməkçilər (məs. lead-in backend köməkçisi) davam edir.
  // Cavab yoxdursa və yalnız köməkçilər işləyirsə, düymə onları dayandırır.
  ui.stop.onclick = () => {
    if (!open?.conv) return;
    const name = findPerson(open.project, open.agent)?.name ?? '';
    const st = states[convKey(open.project, open.agent, open.conv)] ?? {};
    const helpers = st.helpers ?? [];
    const turn = st.turn ?? st.running;
    const unread = (chats[convKey(open.project, open.agent, open.conv)] ?? []).filter((m) => m.steer === 'pending').length + (st.queued ?? 0);
    const text = turn
      ? `${name}-in cari cavabı dayandırılsın?${unread ? ' Claude-un hələ oxumadığı mesajlar ləğv olunacaq.' : ''}${helpers.length ? `\n\nArxa planda işləyən köməkçilər (${helperNames(helpers)}) işləməyə davam edəcək.` : ''}\n\nSöhbət silinmir, sonra yazıb davam etdirmək olar.`
      : `${name}-in arxa planda işləyən köməkçiləri (${helperNames(helpers)}) dayandırılsın?\n\nYarımçıq işləri diskdə qalır.`;
    if (!confirm(text)) return;
    api('/api/stop', open).catch((e) => flash(e.message));
  };
  const helperName = (h) => (h.agent && findPerson(open?.project, h.agent)?.name) || h.agent || (h.type === 'local_bash' ? 'terminal əmri' : 'köməkçi');
  const helperNames = (list) => list.map(helperName).join(', ');
  async function stopHelper(h) {
    if (!open?.conv) return;
    if (!confirm(`Arxa plandakı köməkçi dayandırılsın?\n\n${helperName(h)}: ${h.description}\n\nYarımçıq işi diskdə qalır.`)) return;
    try { await api('/api/stop-helper', { ...open, task: h.id }); } catch (e) { flash(e.message); }
  }
  // arxa planda işləyən köməkçilər (panelin yuxarısında, hər birinin öz ■ düyməsi)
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
      x.title = 'Bu köməkçini dayandır';
      x.onclick = () => stopHelper(h);
      row.append(x);
      return row;
    }));
  }

  // yeni söhbət: köhnələr silinmir, yuxarıdakı siyahıda qalır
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
    if (!confirm(`${name} ilə “${st.title || 'Yeni söhbət'}” söhbəti silinsin?\n\nClaude onu artıq xatırlamayacaq (fayllara toxunulmur). Bu geri qaytarılmır.`)) return;
    try { await api('/api/conv/delete', { project: st.project, agent: st.agent, conv: st.conv }); } catch (e) { flash(e.message); }
  }
  ui.mode.onchange = () => { localStorage.setItem('office-mode', ui.mode.value); };
  ui.mode.value = localStorage.getItem('office-mode') || 'default';

  // söhbətin modeli: işçinin öz modeli (agent faylı) və ya bu söhbət üçün seçilən (Fable, Opus...) — növbəti mesajdan işlənir
  const MODELS = [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5']];
  const CONNECT = '+connect:';
  const modelSel = el('select', 'tp-model');
  modelSel.title = 'Bu söhbətin modeli (birincisi işçinin öz modelidir) — növbəti mesajdan işlənir';
  modelSel.style.flex = '0 1 auto';
  ui.mode.after(modelSel);
  function renderModelSel(st, locked) {
    // yalnız model adı ("Opus 5.5"): birinci seçim işçinin öz modelidir, siyahıda o ad təkrarlanmır
    const own = st.ownModel ? modelName(st.ownModel) : 'Standart';
    const list = MODELS.filter(([id, name]) => name !== own || id === st.pick);
    const boss = open?.project === OFFICE;
    const sig = `${own}|${list.map(([id]) => id).join()}|${ais.map((a) => a.signedIn).join()}|${aiModels.length}|${boss}|${st.pick ?? ''}`;
    if (sig !== modelOpts) {
      modelOpts = sig;
      const first = el('option', null, own);
      first.value = '';
      first.title = 'İşçinin öz modeli';
      const opt = ([id, name]) => { const o = el('option', null, name); o.value = id; return o; };
      const group = (title, items) => { const g = document.createElement('optgroup'); g.label = title; g.append(...items.map(opt)); return g; };
      const other = (a) => aiModels.filter((x) => x.group === a.name && (x.name !== own || x.id === st.pick)).map((x) => [x.id, x.name]);
      modelSel.replaceChildren(first, group('Claude', list),
        ...ais.filter((a) => other(a).length).map((a) => group(a.name, other(a))),
        ...ais.filter((a) => !a.signedIn).map((a) => opt([CONNECT + a.id, a.connect])));
    }
    if (document.activeElement !== modelSel) modelSel.value = st.pick ?? '';
    modelSel.disabled = locked;
  }
  modelSel.onchange = async () => {
    if (!open) return;
    const target = { project: open.project, agent: open.agent };
    if (modelSel.value.startsWith(CONNECT)) {
      const a = ais.find((x) => x.id === modelSel.value.slice(CONNECT.length));
      modelSel.blur();
      modelSel.value = '';
      if (!a) return;
      if (!a.installed && !confirm(`${a.name} ${a.engine} ilə işləyir. Ofis onu öz qovluğuna yükləyəcək (${a.size}), sonra brauzerdə ${a.name} hesabınızla daxil olacaqsınız. Qoşulsun?`)) return;
      flash(a.installed ? `${a.name} girişi brauzerdə açılır…` : `${a.name} yüklənir, bir-iki dəqiqə çəkə bilər…`, 'note');
      try {
        const r = await api('/api/ai/connect', { id: a.id });
        flash(r.opened ? `Brauzerdə ${a.name} hesabınızla daxil olun. Bitəndə modellər bu siyahıda görünəcək.` : `Bu ünvanı brauzerdə açın: ${r.url}`, 'note');
        // giriş bitənə qədər (ən çox 5 dəqiqə) siyahını yeniləyirik
        const ready = () => ais.find((x) => x.id === a.id)?.signedIn;
        for (let i = 0; i < 60 && !ready(); i++) { await new Promise((ok) => setTimeout(ok, 5000)); setAi(await api('/api/ai', {})); }
        if (ready()) flash(`${a.name} qoşuldu: ${aiModels.filter((x) => x.group === a.name).length} model siyahıdadır`, 'note');
      } catch (e) { flash(e.message); }
      return;
    }
    try {
      const r = await api('/api/conv/model', { ...target, conv: open.conv, model: modelSel.value || null });
      if (r.conv && isOpen(target.project, target.agent) && r.conv !== open.conv) showConv(r.conv);
    } catch (e) { flash(e.message); renderPanel(); }
    modelSel.blur();
  };

  // ⚡ fast mode (Claude Code-dakı /fast kimi): söhbət üçün; işləyən söhbətdə dərhal, yoxsa növbəti mesajdan
  const FAST_WHY = {
    free: 'pulsuz planda yoxdur', preference: 'təşkilat söndürüb', extra_usage_disabled: 'hesabda əlavə istifadə (extra usage) söndürülüb',
    network_error: 'şəbəkə xətası', model_not_allowed: 'bu model üçün yoxdur', not_first_party: 'bu provayderdə yoxdur',
    disabled_by_env: 'mühit dəyişəni ilə söndürülüb', sdk_opt_in_required: 'Agent SDK-da açılmayıb', pending: 'yoxlanılır…', unknown: 'naməlum səbəb',
  };
  let fastBusy = false; // sorğu gedir: təkrar klik vəziyyəti geri çevirməsin
  // task: ötürülmüş tapşırığa baxılır — onun öz söhbəti yoxdur, açıq söhbətin ⚡-si ona aid deyil
  function renderFast(st, task) {
    if (!ui.fast) return;
    const on = !task && !!st.fast;
    ui.fast.hidden = tab !== 'chat' || st.caps?.fast === false; // ⚡ bir söhbətindir, Tapşırıqlar siyahısının yox
    ui.fast.setAttribute('aria-pressed', String(on));
    ui.fast.disabled = task || fastBusy;
    // açılıb, amma Claude "işləmir" deyir: düymə solğun, səbəb title-da
    // (sdk_opt_in_required — ⚡ açılmamışdan qalan köhnə cavabdır, növbəti mesajda yenilənir)
    const blocked = on && st.fastState && st.fastState !== 'on' && st.fastWhy !== 'sdk_opt_in_required';
    ui.fast.classList.toggle('warn', !!blocked);
    ui.fast.title = task ? 'Fast mode hər söhbətin özündə açılır. Bu, ötürülmüş tapşırıqdır'
      : !on ? 'Fast mode: bu söhbətdə bağlıdır — basın, daha sürətli cavab (bahalıdır)'
      : blocked ? `Fast mode açılıb, amma işləmir: ${st.fastState === 'cooldown' ? 'limitə görə qısa fasilə (sonra özü qayıdır)' : FAST_WHY[st.fastWhy] ?? st.fastWhy ?? 'naməlum səbəb'}`
      : `Fast mode: yalnız bu söhbətdə açıqdır${st.fastState === 'on' ? '' : ' — növbəti mesajdan'} (basın — bağla)`;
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

  // ---------- söhbətin sürüşdürülməsi ----------
  let chatView = null, stick = false; // stick: növbəti çəkilişdə aşağı en (siz mesaj göndərdiniz)
  const atBottom = () => ui.chat.scrollHeight - ui.chat.scrollTop - ui.chat.clientHeight < 60;
  const jump = el('button', 'tp-jump', '↓ Yeni mesaj');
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
    if (item.source === 'user') return 'Sizdən';
    const giver = findPerson(item.project, item.source);
    return item.source === 'main' ? `${giver?.name ?? 'Rəhbər'}dən` : `${giver?.name ?? item.source}-dən`;
  };
  const STATUS = { running: 'İşləyir', done: 'Bitdi', error: 'Xəta', stopped: 'Dayandırıldı' };
  // iş gedərkən yazılan mesaj
  const STEER = { pending: '⏳ göndərildi · növbəti addımda oxuyacaq', seen: '✓ oxudu', cancelled: '✕ oxunmadı · dayandırıldı' };

  // söhbət siyahısı (Claude-dakı kimi): hər söhbət ayrı nişan, işləyənin yanında ●
  function renderConvs(project, agent, conv) {
    const list = convsOf(project, agent);
    ui.convs.hidden = !list.length || (list.length === 1 && list[0].conv === conv);
    ui.convs.replaceChildren(...list.map((s) => {
      const b = el('button', `tp-conv${s.conv === conv ? ' on' : ''}${s.running ? ' running' : ''}`);
      b.type = 'button';
      b.title = `${s.title || 'Yeni söhbət'}${s.running ? ' — işləyir' : ''}${s.fast ? ' — ⚡ fast mode' : ''}${s.t ? ` · ${clock(s.t)}` : ''}`;
      if (s.running) b.append(el('i', 'tp-conv-dot'));
      // bu söhbətdə cavab gözləyən sual/icazə var
      const waiting = [...asks.values()].filter(({ req }) => req.project === project && req.conv === s.conv && askOwner(req) === s.agent);
      if (waiting.length) {
        b.classList.add('asking');
        b.append(el('i', 'tp-conv-ask', waiting.some(({ req }) => req.kind === 'question') ? '?' : '!'));
        b.title += ` — ${waiting.length} sorğu cavab gözləyir`;
      }
      b.append(el('span', null, s.title || 'Yeni söhbət'));
      if (s.fast) b.append(el('span', null, '⚡')); // fast mode məhz bu söhbətdədir
      if (s.conv === conv && !s.running) {
        const x = el('span', 'tp-conv-x', '✕');
        x.title = 'Bu söhbəti sil';
        x.onclick = (e) => { e.stopPropagation(); removeConv(s); };
        b.append(x);
      }
      b.onclick = () => showConv(s.conv);
      return b;
    }));
    ui.convs.querySelector('.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  // ---------- dəyişən fayllar (Claude-dakı kimi) ----------
  // Cavab bitəndə: "N fayl dəyişdi +a −b"; fayla klik → dəyişiklik (diff). Açıq fayllar yenilənəndə açıq qalır.
  const openDiffs = new Set();
  function changesCard(m) {
    const files = m.files ?? [];
    const li = el('li', 'tp-msg changes');
    const added = files.reduce((n, f) => n + f.added, 0);
    const removed = files.reduce((n, f) => n + f.removed, 0);
    const head = el('div', 'tp-changes-head');
    head.append(el('span', null, `📝 ${files.length} fayl dəyişdi`), el('span', 'tp-add', `+${added}`), el('span', 'tp-del', `−${removed}`));
    li.append(head);
    for (const f of files) {
      const id = `${m.t}:${f.path}`;
      const d = el('details', 'tp-file');
      d.open = openDiffs.has(id);
      d.ontoggle = () => { if (d.open) openDiffs.add(id); else openDiffs.delete(id); };
      const sum = el('summary');
      const slash = f.path.lastIndexOf('/');
      sum.append(el('span', 'tp-file-dir', slash >= 0 ? f.path.slice(0, slash + 1) : ''), el('b', null, f.path.slice(slash + 1)));
      if (f.created) sum.append(el('span', 'tp-file-new', 'yeni'));
      sum.append(el('span', 'tp-add', `+${f.added}`), el('span', 'tp-del', `−${f.removed}`));
      sum.title = f.path;
      d.append(sum);
      const pre = el('div', 'tp-diff');
      for (const [k, t] of f.rows ?? []) {
        const row = el('div', k === '+' ? 'add' : k === '-' ? 'del' : k === '…' ? 'gap' : 'ctx');
        row.append(el('i', null, k === '…' ? '⋯' : k), el('span', null, t));
        pre.append(row);
      }
      if (f.truncated) pre.append(el('div', 'gap', '… qalanı göstərilmir (çox böyükdür)'));
      if (!f.rows?.length && !f.truncated) pre.append(el('div', 'gap', 'Dəyişiklik göstərilə bilmir'));
      d.append(pre);
      li.append(d);
    }
    return li;
  }

  // ---------- ötürülmüş tapşırığın söhbəti ----------
  const delegated = (project, agent) => history.filter((h) => h.project === project && h.agent === agent && h.source !== 'user');
  function taskToShow(project, agent, conv) {
    if (viewTask) return history.find((h) => h.id === viewTask) ?? null;
    return conv ? null : delegated(project, agent).at(-1) ?? null;
  }
  function loadLog(h) {
    const stamp = `${h.status}:${h.end ?? ''}`;
    const cur = logs[h.id];
    if (cur?.loading) return cur;
    // bitmiş tapşırıq dəyişmir; işləyən tapşırığın söhbətini ən çox 5 saniyədə bir yeniləyirik
    if (cur && cur.stamp === stamp && (h.status !== 'running' || Date.now() - cur.at < 5000)) return cur;
    logs[h.id] = { ...cur, stamp, loading: true };
    const before = JSON.stringify([cur?.messages ?? null, cur?.pending ?? null]);
    api('/api/task-log', { id: h.id })
      .then((r) => { logs[h.id] = { stamp, at: Date.now(), found: r.found, messages: r.messages ?? [], pending: r.pending ?? [], model: r.model, modelGuess: r.modelGuess, effort: r.effort }; })
      .catch((e) => { logs[h.id] = { ...cur, stamp, at: Date.now(), loading: false, error: e.message }; })
      // yalnız söhbət (və ya model) dəyişibsə yenidən çəkirik (oxuyarkən səhifə aşağı atılmasın)
      .finally(() => { if (open && (JSON.stringify([logs[h.id].messages ?? null, logs[h.id].pending ?? null]) !== before || logs[h.id].model !== cur?.model || logs[h.id].error)) renderPanel(); });
    return logs[h.id];
  }
  // işləyən tapşırığın söhbəti açıqdırsa, yeni mesajları gətiririk
  setInterval(() => {
    if (!open || ui.panel.hidden || tab !== 'chat') return;
    const h = taskToShow(open.project, open.agent, open.conv);
    if (h?.status === 'running') loadLog(h);
  }, 5000);
  function taskLogItems(h, person, conv) {
    const log = loadLog(h);
    const giver = h.source === 'main' ? 'Rəhbər' : (findPerson(h.project, h.source)?.name ?? h.source);
    const name = person?.name ?? h.agent;
    const head = el('li', 'tp-log-head');
    const top = el('div', 'tp-task-head');
    top.append(el('span', 'tp-task-src', sourceLabel(h)), el('span', `tp-task-st ${h.status}`, STATUS[h.status] ?? h.status), el('time', null, clock(h.t)));
    head.append(top, el('div', 'tp-task-title', h.title));
    head.append(el('small', null, `${giver} bu tapşırığı ${name}-ə öz söhbətindən ötürüb. Aşağıda yazdığınız mesaj bu söhbətə gedəcək (${giver} vasitəsilə) — ${name} qaldığı yerdən davam edəcək. Ayrıca söhbət üçün “＋ Yeni söhbət”.`));
    if (viewTask) {
      const back = el('button', 'tp-log-back', conv ? '← Söhbətə qayıt' : '← Son tapşırıq');
      back.type = 'button';
      back.onclick = () => { viewTask = null; renderPanel(); };
      head.append(back);
    }
    const items = [head];
    const msgs = log.messages ?? [];
    if (log.error) items.push(el('li', 'tp-msg error', log.error));
    else if (log.loading && !log.messages) items.push(el('li', 'tp-empty', 'Söhbət yüklənir…'));
    else if (!log.found) {
      if (h.prompt) { const li = el('li', 'tp-msg user'); li.append(el('b', null, giver), el('div', null, h.prompt)); items.push(li); }
      items.push(el('li', 'tp-empty', 'Söhbətin tam mətni tapılmadı (Claude-un transkript faylı yoxdur).'));
    }
    for (const m of msgs) {
      if (m.role === 'tools') {
        const li = el('li', 'tp-msg tools');
        const d = el('details');
        d.append(el('summary', null, `🔧 ${m.tools.length} addım`));
        for (const t of m.tools) d.append(el('div', null, t));
        li.append(d);
        items.push(li);
      } else if (m.role === 'assistant') {
        const li = el('li', 'tp-msg assistant');
        li.append(el('b', null, name), markdownEl(m.text));
        items.push(withTime(li, m.t));
      } else if (m.role === 'user') {
        const li = el('li', 'tp-msg user');
        li.append(el('b', null, m.you ? 'Siz' : giver), el('div', null, m.text));
        items.push(withTime(li, m.t));
      } else items.push(withTime(el('li', 'tp-msg error', `⚠ ${m.text}`), m.t));
    }
    // yazdığınız, amma işçiyə hələ çatmayan mesajlar (ötürən onu növbəti addımda çatdırır)
    for (const r of log.pending ?? []) {
      const li = el('li', 'tp-msg user');
      li.append(el('b', null, 'Siz'), el('div', null, r.text), el('small', 'tp-queued tp-steer-pending', `⏳ göndərildi · ${name} növbəti addımda oxuyacaq`));
      items.push(li);
    }
    // səbəb transkriptdə yoxdursa (məs. proses düşüb), tarixçədəki nəticəni göstəririk
    if (h.status === 'error' && h.result && !msgs.some((m) => m.role === 'error')) items.push(el('li', 'tp-msg error', `⚠ ${h.result}`));
    if (h.status === 'running') items.push(el('li', 'tp-empty', `● ${name} işləyir…`));
    return items;
  }

  function renderPanel() {
    if (!open) return;
    syncDraft(); // başqa söhbətə keçdiniz: yazı qutusu onun qaralamasını göstərir
    const { project, agent, conv } = open;
    const key = convKey(project, agent, conv);
    const person = findPerson(project, agent);
    const st = (conv && states[key]) || (!conv && fresh[keyOf(project, agent)]) || {};
    const isLead = agent === 'main';
    renderConvs(project, agent, conv);

    ui.room.textContent = `${person?.name ?? agent} · ${person?.role ?? ''}`;
    // layihənin portalı varsa (project.json → "portal"), ona keçid
    if (ui.portal) {
      ui.portal.hidden = !portals[project];
      if (portals[project]) { ui.portal.href = `/portal/${project}/`; ui.portal.textContent = `${portals[project]} ↗`; }
    }
    // ötürülmüş tapşırıq göstərilirsə, model onun söhbətindən gəlir (transkriptdən, yoxsa ötürənin sessiyasından)
    const shownLog = taskToShow(project, agent, conv);
    const lg = shownLog ? logs[shownLog.id] : null;
    const mInfo = lg?.model ? { model: lg.model, effort: lg.effort, guess: lg.modelGuess } : st.model ? { model: st.model, effort: st.effort } : null;
    const model = mInfo ? ` · ${modelName(mInfo.model)}${mInfo.effort ? ` (${mInfo.effort})` : ''}` : '';
    renderModelSel(st, !!shownLog); // ötürülmüş tapşırığın modeli onu verənin sessiyasındandır, burada dəyişmir
    const others = convsOf(project, agent).filter((s) => s.conv !== conv && s.running).length;
    const turn = st.turn ?? st.running; // köhnə serverdə "turn" yoxdur
    const helpers = st.helpers ?? [];
    renderHelpers(helpers);
    const now = turn ? '● işləyir' : st.running ? `● köməkçilər işləyir (${helpers.length})` : st.hasSession ? 'söhbət davam edir' : 'hazırdır';
    // kontekst: hər addımda yenidən oxunan tokenlər; compactAt-a çatanda söhbət avtomatik sıxışdırılır
    const k = (n) => `${Math.round(n / 1000)}k`;
    const full = st.ctx && st.compactAt ? st.ctx / st.compactAt : 0;
    const ctx = st.ctx ? ` · ${full >= 0.8 ? '⚠ ' : ''}kontekst ${k(st.ctx)}${st.compactAt ? `/${k(st.compactAt)}` : ''}` : '';
    ui.state.textContent = `${person?.roomName ?? project} — ${now}${others ? ` · başqa ${others} söhbət işləyir` : ''}${model}${ctx}`;
    ui.state.title = [mInfo ? `Model: ${mInfo.model}${mInfo.effort ? `, effort: ${mInfo.effort}` : ''}${mInfo.guess ? ' (tapşırığı verənin sessiyasından miras)' : ''}` : '',
      st.ctx ? `Kontekst: ${st.ctx.toLocaleString()} token — hər addımda bütün söhbət yenidən oxunur.${st.compactAt ? ` Pəncərə ${k(st.compactAt)}: ~${k(st.compactAt - 33000)}-ya çatanda söhbət avtomatik sıxışdırılır.` : ''} Yeni tapşırıq üçün yeni söhbət açmaq ən ucuzudur.` : ''].filter(Boolean).join('\n');
    ui.state.className = st.running ? 'running' : '';
    ui.stop.hidden = !st.running;
    // ikon düyməsi: mətn yoxdur, izah title-dadır
    ui.stop.title = turn || !helpers.length
      ? `Dayandır — cari cavabı kəsir${helpers.length ? '; arxa plan köməkçiləri işləməyə davam edir' : ''}`
      : 'Köməkçiləri dayandır — arxa planda işləyən köməkçiləri dayandırır';
    ui.stop.setAttribute('aria-label', turn || !helpers.length ? 'Dayandır' : 'Köməkçiləri dayandır');
    renderFast(st, !!shownLog);
    ui.send.disabled = false; // işləyərkən yazılan mesaj dərhal Claude-a gedir, o, növbəti addımda oxuyur
    ui.send.textContent = 'Göndər';
    const shownTask = taskToShow(project, agent, conv);
    const suggestion = suggestionNow();
    ui.input.classList.toggle('tp-suggest', !!suggestion);
    ui.input.placeholder = suggestion
      ? `${suggestion}   ⇥ Tab`
      : shownTask
      ? `${person?.name ?? agent}-ə yazın — bu tapşırığın söhbətinə gedəcək, qaldığı yerdən davam edəcək (Enter: göndər)`
      : turn
      ? `${person?.name ?? ''} işləyir. Yazdığınız mesaj dərhal çatacaq və növbəti addımda oxunacaq (məs. “dayan”, “başqa cür et”).`
      : st.running
        ? `${person?.name ?? ''}-in köməkçiləri arxa planda işləyir. Yazdığınız mesaj dərhal gedəcək.`
      : isLead
        ? 'Rəhbərə tapşırıq yazın — o, işi agentlərə paylayacaq (Enter: göndər)'
        : `${person?.name ?? agent} (${agent}) üçün tapşırıq yazın — birbaşa ona gedəcək (Enter: göndər)`;

    for (const b of ui.tabs) b.classList.toggle('on', b.dataset.tab === tab);
    ui.chat.hidden = tab !== 'chat';
    ui.history.hidden = tab !== 'history';

    // söhbət (və ya ötürülmüş tapşırığın söhbəti)
    const prevTop = ui.chat.scrollTop, prevHeight = ui.chat.scrollHeight;
    const wasAtBottom = atBottom();
    const shown = taskToShow(project, agent, conv);
    if (shown) ui.chat.replaceChildren(...taskLogItems(shown, person, conv));
    else ui.chat.replaceChildren(...(chats[key] ?? []).map((m) => {
      if (m.role === 'changes') return changesCard(m);
      // başqa işçiyə (sub-agentə) yazdığınız mesaj bu sessiyadan keçir, amma bu işçiyə aid deyil: kiçik qeyd kimi
      if (m.relay) {
        const li = el('li', 'tp-msg note tp-relay');
        li.textContent = `↪ ${m.relay}-ə yazdığınız mesaj ona çatdırıldı: “${m.text.length > 120 ? `${m.text.slice(0, 120)}…` : m.text}”`;
        if (m.relayAgent) {
          li.title = `${m.relay}-in panelini aç`;
          li.onclick = () => openPanel(project, m.relayAgent);
        }
        return li;
      }
      const li = el('li', `tp-msg ${m.role}`);
      if (m.role === 'assistant') li.append(el('b', null, person?.name ?? 'Rəhbər'), markdownEl(m.text));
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
      if (m.queued) li.append(el('small', 'tp-queued', '⏳ iş bitəndən sonra göndərildi'));
      if (m.steer) li.append(el('small', `tp-queued tp-steer-${m.steer}`, STEER[m.steer] ?? ''));
      // cavabın içində oxunan mesaj Claude sessiyasında ayrıca mesaj deyil: ona qayıtmaq olmur
      if (m.role === 'user' && m.uuid && !m.steer) {
        // işçi işləyəndə də görünür: basanda kart xəbər verir ki, qayıtmaq işi dayandıracaq
        if (rewinding?.uuid === m.uuid) li.append(rewindCard(m, st));
        else li.append(rewindActions(m));
      }
      return li;
    }));
    if (!ui.chat.children.length) ui.chat.append(el('li', 'tp-empty', isLead
      ? 'Hələ söhbət yoxdur. Tapşırıq yazın, Rəhbər onu agentlərə paylayacaq.'
      : `Hələ söhbət yoxdur. Yazdığınız tapşırıq birbaşa ${person?.name ?? agent}-ə gedəcək.`));
    // Yuxarı sürüşdürüb köhnə mesajları oxuyursunuzsa, yeni cavab gələndə yer dəyişmir (yalnız "↓ Yeni mesaj" çıxır).
    // Aşağıya avtomatik yalnız: söhbət yenicə açılanda, siz artıq aşağıdaydınızsa və ya özünüz mesaj göndərəndə.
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

    // tapşırıqlar (ən yenisi yuxarıda). Sizin mesajlarınız söhbətə görə birləşir: bir söhbət — bir kart
    // (Claude-dakı kimi; "Yeni söhbət" açanda yeni kart). Ötürülmüş tapşırıqlar ayrı-ayrı qalır.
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
    if (!mine.length) ui.history.append(el('li', 'tp-empty', 'Hələ tapşırıq olmayıb.'));
    }

    // sorğular: yalnız soruşulduğu söhbətdə görünür (başqa söhbətlərin düyməsində ❓ nişanı olur).
    // Köməkçi (sub-agent) soruşubsa: həm ötürənin həmin söhbətində, həm də köməkçinin ötürülmüş tapşırığına baxanda.
    ui.asks.replaceChildren();
    for (const a of asks.values()) {
      const { req } = a;
      if (req.project !== project) continue;
      const owner = askOwner(req);
      const here = owner === agent ? req.conv === conv && !shown : req.agent === agent && !!shown;
      if (here) ui.asks.append(buildCard(a, 'panel'));
    }
  }

  // sizin bir söhbətiniz: başlıq — söhbətin adı (yoxsa ilk mesaj), içində bütün mesajlar
  function chatCard(msgs, project, agent) {
    const last = msgs.at(-1);
    // vəziyyət — son mesajınkı (əvvəlki mesajların "running" qalması köhnə, bitməmiş qeyddir)
    const status = last.status;
    const sess = last.session ?? msgs.find((m) => m.session)?.session;
    const conv = convsOf(project, agent).find((s) => sess && (s.session === sess || s.fromSession === sess));
    const li = el('li', `tp-task ${status}`);
    const head = el('div', 'tp-task-head');
    head.append(el('span', 'tp-task-src', 'Sizdən'), el('span', `tp-task-st ${status}`, STATUS[status] ?? status), el('time', null, clock(last.t)));
    // ofisdə nişanı yoxdursa (köhnə, terminaldan, fork olunmuş): server sessiyanın surətini yeni nişan kimi açır
    const openIt = conv ? () => { tab = 'chat'; if (open?.conv === conv.conv && !viewTask) renderPanel(); else showConv(conv.conv); }
      : sess ? () => openSession(project, agent, sess, conv?.title || msgs[0].title) : null;
    li.append(head, el('div', 'tp-task-title', conv?.title || msgs[0].title));
    if (msgs.length > 1) li.append(el('div', 'tp-task-count', `${msgs.length} mesaj`));
    const details = el('div', 'tp-task-details');
    details.append(el('div', 'tp-task-label', 'Mesajlar'));
    for (const m of msgs) {
      const row = el('div', 'tp-task-msg');
      row.append(el('time', null, clock(m.t)), el('span', null, m.title));
      details.append(row);
    }
    if (last.result) details.append(el('div', 'tp-task-label', 'Son cavab'), markdownEl(last.result, 'tp-task-text'));
    li.append(details);
    return cardClicks(li, head, openIt, 'Söhbəti açır — qaldığı yerdən davam edə bilərsiniz');
  }

  // kartın özünə klik — söhbəti açır (Claude-dakı kimi); ▾ — kartın içindəkiləri göstərir
  function cardClicks(li, head, openIt, hint) {
    const details = li.querySelector('.tp-task-details');
    if (details?.children.length) {
      const more = el('button', 'tp-task-more', '▾');
      more.type = 'button';
      more.title = 'Ətraflı';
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

  // ötürülmüş tapşırıq: bitibsə — işçinin öz söhbəti kimi (ayrıca nişan), işləyirsə — canlı söhbətinə baxış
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
      // transkript tapılmadı və s.: köhnə qayda — tapşırığın söhbətinə baxış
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

  // Rəhbərin tapşırıqları: hook-u olmadığı üçün tarixçədə yoxdur — onun söhbətlərindən və
  // işçilərə göndərdiyi tapşırıq söhbətlərindən qurulur
  const REHBER_PREFIX = '📄 Rəhbərdən tapşırıq:';
  function rehberItems() {
    const out = [];
    for (const st of Object.values(states)) {
      const msgs = chats[convKey(st.project, st.agent, st.conv)] ?? [];
      if (!msgs.length) continue;
      if (st.project === OFFICE && st.agent === 'main') out.push({ t: st.t ?? msgs.at(-1).t, st });
      else if (msgs.find((m) => m.role === 'user')?.text?.startsWith(REHBER_PREFIX)) out.push({ t: st.t ?? msgs.at(-1).t, st });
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
    head.append(el('span', 'tp-task-src', mineToo ? 'Sizdən' : `→ ${person?.name ?? st.agent}${person?.roomName ? ` · ${person.roomName}` : ''}`),
      el('span', `tp-task-st ${status}`, STATUS[status] ?? status), el('time', null, clock(st.t ?? msgs.at(-1)?.t)));
    const first = msgs.find((m) => m.role === 'user')?.text ?? '';
    const title = mineToo ? (st.title || first) : first.slice(REHBER_PREFIX.length).split('\n')[0].trim();
    li.append(head, el('div', 'tp-task-title', title || 'Söhbət'));
    const details = el('div', 'tp-task-details');
    if (lastReal) details.append(el('div', 'tp-task-label', 'Son cavab'), markdownEl(lastReal.text ?? '', 'tp-task-text'));
    li.append(details);
    const openIt = () => {
      tab = 'chat';
      if (mineToo) { if (open?.conv === st.conv && !viewTask) renderPanel(); else showConv(st.conv); }
      else openPanel(st.project, st.agent, st.conv);
    };
    return cardClicks(li, head, openIt, mineToo ? 'Söhbəti açır' : `${person?.name ?? st.agent}-in bu tapşırıq söhbətini açır`);
  }

  function taskCard(h) {
    const li = el('li', `tp-task ${h.status}`);
    const head = el('div', 'tp-task-head');
    head.append(el('span', 'tp-task-src', sourceLabel(h)), el('span', `tp-task-st ${h.status}`, STATUS[h.status] ?? h.status), el('time', null, clock(h.t)));
    li.append(head, el('div', 'tp-task-title', h.title));
    const details = el('div', 'tp-task-details');
    if (h.prompt && h.prompt !== h.title) details.append(el('div', 'tp-task-label', 'Tapşırıq'), el('div', 'tp-task-text', h.prompt));
    if (h.result) details.append(el('div', 'tp-task-label', 'Nəticə'), markdownEl(h.result, 'tp-task-text'));
    if (details.children.length) li.append(details);
    const adopted = Object.values(states).find((s) => s.fromTask === h.id);
    const hint = adopted ? 'Bu tapşırığın söhbətini açır — yazdığınız birbaşa işçiyə gedir'
      : h.status === 'running' ? 'İşləyən tapşırığın söhbətinə baxış (bitəndən sonra ayrıca söhbət kimi açılır)'
      : 'Ayrıca söhbət kimi açır — yazdığınız birbaşa işçiyə gedir, qaldığı yerdən davam edir';
    return cardClicks(li, head, h.source === 'user' ? null : () => openTask(h), hint);
  }

  // ---------- əvvəlki mesaja qayıtmaq ----------
  // Claude Code-dakı kimi: mesajın altında tək "↩ Bura qayıt" düyməsi. Söhbət həmin mesajdan əvvələ qayıdır,
  // mətni yazı qutusuna düşür — istəsəniz dəyişib, istəsəniz olduğu kimi yenidən göndərirsiniz. Əvvəlcə
  // soruşur ki, Claude-un o vaxtdan bəri fayllarda etdiyi dəyişikliklər də geri qaytarılsın, yoxsa qalsın.
  let rewinding = null; // { uuid, preview, busy }

  function rewindActions(m) {
    const row = el('div', 'tp-msg-actions');
    const back = el('button', null, '↩ Bura qayıt');
    back.type = 'button';
    back.title = 'Söhbəti bu mesajdan əvvələ qaytar (mesaj yazı qutusuna düşür, dəyişib yenidən göndərə bilərsiniz)';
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
    if (rewinding?.uuid !== m.uuid) return; // bu arada ləğv edilib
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
      // söhbət geri qayıtdı: mesajın mətni yazı qutusuna düşür ki, dəyişib (və ya olduğu kimi) yenidən göndərəsiniz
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
    card.append(el('div', 'tp-rewind-title', 'Bu mesajdan əvvələ qayıdılsın?'));
    card.append(el('div', 'tp-rewind-text', 'Söhbət bu mesajdan əvvəlki nöqtəyə qayıdacaq: ondan sonrakı mesajlar silinəcək və Claude onları xatırlamayacaq. Mesajın mətni yazı qutusuna düşəcək.'));
    if (st.running || preview?.running) card.append(el('div', 'tp-rewind-text tp-rewind-warn', '⚠ İşçi hazırda işləyir: qayıtmaq üçün onun işi (arxa plandakı köməkçilər də) dayandırılacaq.'));

    const files = preview?.files ?? [];
    if (!preview) card.append(el('div', 'tp-rewind-files muted', 'Fayl dəyişiklikləri yoxlanılır…'));
    else if (files.length) {
      card.append(el('div', 'tp-rewind-text', `Bu mesajdan bəri Claude ${files.length} faylı dəyişib (+${preview.insertions} −${preview.deletions}). Bu dəyişikliklər də geri qaytarılsın?`));
      const list = el('ul', 'tp-rewind-files');
      for (const f of files.slice(0, 6)) list.append(el('li', null, f));
      if (files.length > 6) list.append(el('li', 'muted', `və daha ${files.length - 6} fayl`));
      card.append(list);
    } else if (preview.canRewind) card.append(el('div', 'tp-rewind-files muted', 'Bu mesajdan bəri Claude fayllarda dəyişiklik etməyib.'));
    else card.append(el('div', 'tp-rewind-files muted', `Fayl dəyişikliklərini geri qaytarmaq olmur${preview.error ? `: ${preview.error}` : ''}. Yalnız söhbət geri qayıdacaq.`));
    if (files.length) card.append(el('small', 'tp-rewind-hint', 'Terminal (Bash) ilə edilən dəyişikliklər geri qaytarılmır.'));

    const row = el('div', 'ask-buttons');
    const btn = (text, cls, action) => {
      const b = el('button', cls, text);
      b.type = 'button';
      b.disabled = busy || (!preview && cls !== 'no');
      b.onclick = action;
      row.append(b);
    };
    if (files.length) {
      btn('Söhbəti və kodu qaytar', 'yes', () => doRewind(m, { code: true, conversation: true }));
      btn('Yalnız söhbəti', null, () => doRewind(m, { code: false, conversation: true }));
      btn('Yalnız kodu', null, () => doRewind(m, { code: true, conversation: false }));
    } else {
      btn('Geri qayıt', 'yes', () => doRewind(m, { code: false, conversation: true }));
    }
    btn('Ləğv et', 'no', () => { rewinding = null; renderPanel(); });
    card.append(row);
    if (busy) card.append(el('small', 'tp-rewind-hint', st.running ? 'İş dayandırılır və geri qaytarılır…' : 'Geri qaytarılır…'));
    return card;
  }
  ui.panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && rewinding && !rewinding.busy) { rewinding = null; renderPanel(); }
  });

  // ---------- kartlar ----------
  function buildCard(a, where) {
    const { req } = a;
    const person = findPerson(req.project, req.agent);
    const card = el('div', `ask-card ${req.kind} ${where}`);
    card.append(el('div', 'ask-who', `${person?.name ?? 'Rəhbər'} soruşur`));

    if (req.kind === 'permission') {
      card.append(el('div', 'ask-title', req.title));
      if (req.detail) card.append(el('code', 'ask-detail', req.detail));
      const row = el('div', 'ask-buttons');
      const yes = el('button', 'yes', 'İcazə ver');
      const no = el('button', 'no', 'Rədd et');
      yes.onclick = () => reply(req.id, { allow: true });
      no.onclick = () => reply(req.id, { allow: false });
      row.append(...(req.defaultToNo ? [no, yes] : [yes, no]));
      card.append(row);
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
        other.placeholder = 'Başqa cavab…';
        other.oninput = () => { answers[q.question] = other.value; };
        opts.append(other);
        card.append(opts);
      }
      const send = el('button', 'yes', 'Cavab ver');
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

  // soruşan insanın başının üstündə kiçik ❓/✋ nişanı; klik → onun paneli açılır, sual kartı orada cavablanır
  function attachFloating(a) {
    const { req } = a;
    const person = findPerson(req.project, req.agent);
    if (!person) return;
    const q = req.kind === 'question';
    const badge = el('button', `ask-badge ${req.kind}`, q ? '?' : '!');
    badge.type = 'button';
    badge.title = q ? `${person.name}: sualım var — cavab ver` : `${person.name}: icazə lazımdır`;
    badge.onclick = (e) => {
      e.stopPropagation();
      person.open?.(); // premium ofis: kamera yaxınlaşır, insan seçilir
      tab = 'chat';
      // sorğunun soruşulduğu söhbət açılır (köməkçi soruşubsa — onu işə salanın söhbəti)
      viewTask = null;
      openPanel(req.project, askOwner(req), req.conv);
    };
    a.cards.push(badge);
    person.attachCard(badge);
  }

  // yeni sorğu: kart + bir dəfə "Sualım var" mesajı (+ səs). Kartlar yenidən bağlananda təkrar olunmur.
  function addAsk(req, { sound = true } = {}) {
    if (asks.has(req.id)) return;
    const a = { req, cards: [] };
    asks.set(req.id, a);
    attachFloating(a);
    findPerson(req.project, req.agent)?.say(req.kind === 'question' ? '❓ Sualım var' : '✋ İcazə lazımdır', '', 4000, { ask: req.id });
    if (sound) chime(req.kind);
    renderPanel();
  }
  function closeAsk(id) {
    const a = asks.get(id);
    if (!a) return;
    for (const c of a.cards) c.remove();
    asks.delete(id);
    renderPanel();
  }

  // sorğunun aid olduğu söhbətin sahibi. req.agent soruşandır: o, başqasının söhbətində işləyən köməkçi ola bilər.
  // Söhbət id-ləri unikaldır, ona görə sahibi söhbətin özündən tapırıq.
  function askOwner(req) {
    if (states[convKey(req.project, req.agent, req.conv)]) return req.agent;
    const s = Object.values(states).find((x) => x.project === req.project && x.conv === req.conv);
    return s?.agent ?? req.agent;
  }

  // conv verilməyibsə: yalnız işçi yoxlanılır
  const isOpen = (project, agent, conv) => !!open && open.project === project && open.agent === (agent || 'main')
    && (conv === undefined || open.conv === conv);

  return {
    openPanel,
    // başqa yerdən (məs. premium ofisin Rəhbər qutusundan) yapışdırılan şəkilləri açıq panelə əlavə edir
    attach(files, text = '') {
      if (text && !ui.input.value.trim()) ui.input.value = text;
      return addFiles([...files]);
    },
    // bina yenilənəndə insanlar yenidən yaranır: kartları yenidən bağlayırıq
    reattach() {
      for (const a of asks.values()) {
        for (const c of a.cards) c.remove();
        a.cards = [];
        attachFloating(a);
      }
      renderPanel();
    },
    handle(msg) {
      // köhnə server (söhbət id-si olmadan): işçinin tək söhbəti "1" sayılır — yeni server də onu belə köçürür
      if ((msg.type === 'chat-reset' || msg.type === 'task-state') && msg.conv == null) msg.conv = '1';
      if (msg.type === 'chat' && msg.msg && msg.msg.conv == null) msg.msg.conv = '1';
      switch (msg.type) {
        case 'snapshot': {
          portals = Object.fromEntries((msg.config?.projects ?? []).filter((p) => p.portal).map((p) => [p.id, p.portal]));
          const t = msg.tasks ?? {};
          for (const [k, list] of Object.entries(t.chats ?? {})) chats[k.includes('#') ? k : `${k}#1`] = list;
          for (const s of t.states ?? []) states[convKey(s.project, s.agent, (s.conv ??= '1'))] = s;
          if (open && !open.conv) open.conv = pickConv(open.project, open.agent);
          for (const r of t.asks ?? []) addAsk(r, { sound: false }); // səhifə açılanda səs yox
          history = msg.history ?? [];
          renderPanel();
          break;
        }
        case 'chat': {
          const m = msg.msg;
          (chats[convKey(m.project, m.agent, m.conv)] ??= []).push(m);
          if (m.role === 'assistant') findPerson(m.project, m.agent)?.say(`💬 ${m.text.slice(0, 140)}`, '', 7000);
          // cavab gəldi: eni özünüz seçməmisinizsə, panel oxumaq üçün genişlənir
          if (m.role === 'assistant' && isOpen(m.project, m.agent, m.conv) && !savedWidth() && width() < WIDE) setWidth(WIDE, false);
          if (isOpen(m.project, m.agent)) renderPanel();
          break;
        }
        case 'chat-update': {
          // iş gedərkən yazılan mesajın vəziyyəti dəyişdi (Claude oxudu / ləğv olundu)
          const m = (chats[convKey(msg.project, msg.agent, msg.conv ?? '1')] ?? []).find((x) => x.uuid === msg.uuid);
          if (m) Object.assign(m, msg.patch);
          if (isOpen(msg.project, msg.agent)) renderPanel();
          break;
        }
        case 'chat-reset':
          // tam sıfırlama və ya əvvəlki mesaja qayıdış (onda server qalan mesajları göndərir)
          chats[convKey(msg.project, msg.agent, msg.conv)] = msg.chat ?? [];
          if (isOpen(msg.project, msg.agent, msg.conv) && rewinding && !msg.chat?.some((m) => m.uuid === rewinding.uuid) && !rewinding.busy) rewinding = null;
          renderPanel();
          break;
        case 'task-state':
          states[convKey(msg.project, msg.agent, msg.conv)] = msg;
          // söhbəti olmayan işçinin paneli açıqdır: ilk söhbəti (məs. Rəhbərin verdiyi tapşırıq) göstəririk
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
    },
  };
}
