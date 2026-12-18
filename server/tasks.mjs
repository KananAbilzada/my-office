// Ofisdən verilən tapşırıqlar: Claude-u layihənin öz qovluğunda (Claude Agent SDK ilə) işə salır.
//
// - Hər işçinin öz söhbətləri var: Rəhbər (agent "main") və hər sub-agent ayrıca. Bir işçinin bir neçə
//   söhbəti ola bilər və onlar eyni vaxtda işləyə bilər (hər birinin öz Claude sessiyası).
//   Agentə verilən tapşırıq birbaşa ona gedir: sessiya Claude Code-un tam təlimatı + həmin agentin faylı ilə işləyir.
// - Cavab yazanda eyni sessiya davam edir.
// - Claude icazə istəyəndə və ya sual verəndə tapşırıq dayanır, sorğu ofisə göndərilir və
//   cavabınızı gözləyir. Sorğu hansı agentdən gəlibsə, kart onun üzərində açılır.
// - Layihənin öz ayarları (agentlər, CLAUDE.md, hook-lar, icazələr) terminaldakı kimi yüklənir.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { PROVIDERS, providerOf } from './providers/index.mjs';
import { claudeAccount } from './providers/accounts.mjs';
import { createChangeTracker } from './changes.mjs';
import { inheritSubagents, agentIdIn, lastContext } from './agentlog.mjs';
import path from 'node:path';
import { agentsDir, MODEL_RE } from './lib.mjs';

// İşçi terminaldakı / Claude app-dakı Claude kimi işləsin: Claude Code-un tam sistem təlimatı + agentin öz faylı.
// SDK-da systemPrompt verilməsə, Claude Code təlimatı əvəzinə qısa "You are a Claude agent..." sətri gedir;
// `agent` seçimi isə agent faylını Claude Code təlimatının YERİNƏ qoyur (terminaldakı "claude --agent" kimi).
// Onda Claude istifadəçi ilə necə danışmağı (məs. iş gedərkən verilən suala cavab) bilmir.
function agentPrompt(projectId, agent) {
  const none = { body: '', effort: null };
  if (!agent || agent === 'main') return none;
  try {
    const text = fs.readFileSync(path.join(agentsDir(projectId), `${agent}.md`), 'utf8');
    const head = text.match(/^---\s*\n([\s\S]*?)\n---[ \t]*\n?/);
    return {
      body: (head ? text.slice(head[0].length) : text).trim(),
      effort: head?.[1].match(/^effort:\s*["']?(\w+)/m)?.[1] ?? null,
    };
  } catch { return none; }
}

// Claude olmayan AI-lar (Gemini, ChatGPT) öz proqramlarının adı ilə tanış olur ("Mən Antigravity-yəm"):
// işçinin ofisdəki adı agent faylında yox, project.json → people-dadır, ona görə təlimatın əvvəlinə yazılır
function identityOf(project, agent) {
  const who = !project.office && project.people?.find((x) => x.agent === agent);
  if (!who?.name) return '';
  return `Your name is ${who.name}${who.role ? ` (${who.role})` : ''}: you work in the user's office (My Office) on the "${project.room || project.name || project.id}" project. When you introduce yourself or are asked your name, say ${who.name}, not the name of the program you run in.`;
}

// Claude hesabı ilə bağlı xətalar (SDK assistant mesajının error sahəsi): istifadəçiyə nə etməli olduğunu deyirik
const AUTH_ERRORS = new Set(['authentication_failed', 'oauth_org_not_allowed', 'account_on_hold', 'verification_required']);
const AUTH_TEXT = 'Claude hesabına giriş lazımdır: girişin vaxtı bitib və ya hesabdan çıxılıb. 🕸 Xəritə → Siz → Redaktə → “AI hesabları” → Claude → “Daxil ol” (və ya “Hesabı dəyiş”), sonra mesajı yenidən göndərin.';

// cavab bitəndən sonra Claude-un növbəti mesaj təklifini (prompt_suggestion) ən çox bu qədər gözləyirik
const SUGGEST_WAIT = 15_000;
// /goal dövrəsi: bir cavabın içində işçi bu qədər ardıcıl alət çağırmadan "bitirir", amma /goal yoxlayıcısı (Stop hook)
// onu hər dəfə geri qaytarırsa (işçi şərti özü ödəyə bilmir, eyni "gözləyirəm" cavabını təkrarlayır), ofis dövrəni
// dayandırıb goal-u silir. Claude Code özü yalnız 9 bloklamadan sonra kəsir, sonra hər yeni mesajda yenə başlayır.
const GOAL_IDLE_LIMIT = 3;
// komanda yoldaşının geri dönüşü soruşanın söhbətinə yalnız onun konteksti sıxışdırma pəncərəsinin bu hissəsindən azdırsa düşür
// (250k pəncərədə ~150k); çox şişibsə, yeni söhbət açılır
const BACK_SHARE = 0.6;
const MODES = new Set(['default', 'acceptEdits', 'auto', 'plan']);
const keyOf = (project, agent) => `${project}:${agent || 'main'}`;
// Bir işçinin bir neçə söhbəti ola bilər (Claude-dakı kimi): hər birinin öz Claude sessiyası var və
// eyni vaxtda işləyə bilərlər. Açar: "layihə:agent#söhbət".
const convKey = (project, agent, id) => `${keyOf(project, agent)}#${id}`;
const newId = () => crypto.randomUUID().slice(0, 8);
const titleOf = (text) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);

// storeFile: söhbətlər və sessiya id-ləri burada saxlanılır ki, server yenidən başlayanda itməsin
// sessionOptions(c, project): söhbətə əlavə Claude seçimləri (məs. ofis Rəhbərinin aləti və təlimatı)
// defaults(): office.json-dakı model və effort (məs. { model: 'claude-opus-5-5', effort: 'high' })
// köməkçi siyahılarını id-yə görə birləşdirir
const mergeHelpers = (...lists) => {
  const out = new Map();
  for (const l of lists) for (const h of l ?? []) if (h?.id) out.set(h.id, h);
  return [...out.values()];
};

// Claude in Chrome tab-ları prosesə bağlıdır: ofis hər cavabdan sonra prosesi bağlayır, növbəti mesajın yeni prosesi
// köhnə tab-ları görə bilmir və eyni linki yenə yeni tab-da açır. Ona görə: bu cavabda tab açan Claude cavabı
// bitirməzdən əvvəl açdığı tab-ları bağlamalıdır (Stop hook-u bir dəfə geri qaytarır). Növbəti dəfə təzə tab açılır.
const CHROME = 'mcp__claude-in-chrome__';
function chromeTabHooks() {
  let opened = false;
  let closed = false;
  const track = async (inp) => {
    const name = inp.tool_name ?? '';
    const ti = inp.tool_input ?? {};
    if (name === `${CHROME}tabs_create_mcp` || (name === `${CHROME}navigate` && ti.newTab) || (name === `${CHROME}tabs_context_mcp` && ti.createIfEmpty)) opened = true;
    if (name === `${CHROME}tabs_close_mcp`) closed = true;
    return {};
  };
  const stop = async (inp) => {
    const leftOpen = opened && !closed && !inp.stop_hook_active;
    opened = false;
    closed = false;
    if (!leftOpen) return {};
    return {
      decision: 'block',
      reason: 'Office rule (Chrome tabs): you opened Chrome tabs in this turn and did not close them. The next message runs in a new browser session that cannot see or reuse these tabs, so leaving them open makes duplicate tabs of the same link. Close every tab you opened in this turn with tabs_close_mcp now (call tabs_context_mcp first if you need the ids), then finish. Keep a tab open only if the user must act in it right now (for example to sign in), and say so in one line.',
    };
  };
  return {
    PostToolUse: [{ matcher: `${CHROME}.*`, hooks: [track] }],
    Stop: [{ hooks: [stop] }],
  };
}

// onReply(replyTo, { ok, text, from }): işçidən soruşulan sual bitdi (ask_teammate) — cavab soruşana qaytarılır
// modelFor(c): işçinin öz modeli (agent faylından) və ya null → ofisin standart modeli
// compactWindow(): avtomatik sıxışdırma pəncərəsi (tokenlə, ≥100000); verilməyibsə 200000
export function createTasks({ broadcast, getProject, storeFile, sessionOptions = () => ({}), defaults = () => ({}), onReply = () => {}, onHook = () => {}, modelFor = () => null, compactWindow = () => undefined }) {
  // c.pick: bu söhbət üçün paneldə seçilmiş model (agentin öz modelindən üstündür); yoxdursa — agentin öz modeli, sonra ofisin standartı
  const modelOf = (c) => c.pick ?? modelFor(c) ?? defaults().model ?? null;
  // söhbətin hazırkı sessiyası hansı AI-dadır (sessiya yoxdursa — seçilmiş modelin AI-ı)
  const sessionProvider = (c) => (c.sessionId ? PROVIDERS[c.provider ?? 'claude'] : null) ?? providerOf(modelOf(c));
  const shownModel = (c) => {
    const want = c.pick ?? modelFor(c);
    const family = want?.replace(/^claude-/, '').split('-')[0];
    return want && !(c.model ?? '').includes(family) ? want : (c.model ?? modelOf(c));
  };
  const windowOf = () => Math.max(100000, Number(compactWindow()) || 200000);
  const convs = new Map();     // "layihə:agent#söhbət" → { id, project, agent, title, created, t, sessionId, running, mode, chat: [] }
  const pending = new Map();   // sorğu id → { req, resolve, input }
  const toolOwner = new Map(); // tool_use_id → agent_type (hook-lardan)
  const agentType = new Map(); // agent_id → agent_type (hook-lardan)

  // ---------- diskdə saxlamaq ----------
  try {
    const saved = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
    for (const [k, s] of Object.entries(saved)) {
      // köhnə formatlarda açar "layihə" və ya "layihə:agent" idi (işçinin tək söhbəti)
      const [who, savedId] = k.split('#');
      const [project, agent = 'main'] = who.split(':');
      const id = savedId || s.id || '1';
      const chat = s.chat ?? [];
      const created = s.created ?? chat[0]?.t ?? Date.now();
      convs.set(convKey(project, agent, id), {
        id, project, agent, title: s.title ?? titleOf(chat.find((m) => m.role === 'user')?.text),
        created, t: s.t ?? chat.at(-1)?.t ?? created,
        sessionId: s.sessionId ?? null, forkAt: s.forkAt ?? null, running: null,
        model: s.model ?? null, provider: s.provider ?? null, pick: s.pick ?? null, fast: !!s.fast, mode: MODES.has(s.mode) ? s.mode : 'default',
        chat: chat.map((m) => ({ ...m, agent: m.agent ?? agent, conv: id })), queue: [],
        // arxa planda işləyərkən proses öldü (ofis yenidən başladı): köməkçilər yarımçıq qaldı
        interrupted: mergeHelpers(s.interrupted, s.helpersLive),
        killedAtStart: s.helpersLive ?? [],
        replyTo: s.replyTo ?? null, // başqa işçinin sualıdır: cavab ona qayıdır
        // bu söhbət hansı işçinin hansı söhbətindən gələn istəklər üçündür (ask_teammate): davam istəkləri bura düşür
        askedBy: s.askedBy ?? (s.replyTo ? { agent: s.replyTo.agent, conv: s.replyTo.conv } : null),
        // başqa söhbətlər bura birləşdirilib: onların məzmunu Claude-a növbəti mesajla bir dəfə deyilir (run())
        carry: s.carry ?? null,
        suggestion: s.suggestion ?? null, // Claude-un növbəti mesaj təklifi (yazı sahəsində placeholder)
        fromTask: s.fromTask ?? null, // ötürülmüş tapşırıqdan (sub-agentin transkriptindən) açılıb
        account: s.account ?? null, // söhbətin son mesajı hansı AI hesabı ilə getdi (run → hesab dəyişibmi)
        fromSession: s.fromSession ?? null, // köhnə söhbətdən (başqa Claude sessiyasının surətindən) açılıb
        ctx: s.ctx ?? (s.sessionId ? lastContext(s.sessionId) : null), // söhbətin son kontekst ölçüsü (token)
      });
    }
  } catch {} // fayl hələ yoxdur
  let saveTimer, saveNow = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveNow = () => {
      saveNow = null;
      const data = Object.fromEntries([...convs].map(([k, s]) => [k, {
        id: s.id, title: s.title, created: s.created, t: s.t, sessionId: s.sessionId, forkAt: s.forkAt, model: s.model, mode: s.mode, chat: s.chat,
        // işləyən köməkçilər: ofis bu anda bağlansa, növbəti açılışda onların yarımçıq qaldığını bilirik
        helpersLive: s.running ? (s.helpers ?? []) : [], interrupted: s.interrupted ?? [],
        ...(s.replyTo ? { replyTo: s.replyTo } : {}),
        ...(s.askedBy ? { askedBy: s.askedBy } : {}),
        ...(s.carry ? { carry: s.carry } : {}),
        ...(s.fromTask ? { fromTask: s.fromTask } : {}),
        ...(s.fromSession ? { fromSession: s.fromSession } : {}),
        ...(s.ctx ? { ctx: s.ctx } : {}),
        ...(s.account ? { account: s.account } : {}),
        ...(s.pick ? { pick: s.pick } : {}),
        ...(s.provider && s.provider !== 'claude' ? { provider: s.provider } : {}),
        ...(s.fast ? { fast: true } : {}),
        ...(s.suggestion ? { suggestion: s.suggestion } : {}),
      }]));
      // söhbətdə layihəyə aid məlumat ola bilər: fayl yalnız sizin istifadəçiniz üçün oxunaqlıdır
      fs.writeFileSync(storeFile, JSON.stringify(data, null, 1), { mode: 0o600 });
    };
    saveTimer = setTimeout(() => saveNow?.(), 400);
  };

  const convsOf = (project, agent = 'main') => [...convs.values()].filter((c) => c.project === project && c.agent === agent);
  // ofis yenidən başladı, köməkçilər yarımçıq qaldı: söhbətdə qeyd (Claude-a növbəti mesajda deyilir — run())
  const interruptedAtStart = [];
  for (const c of convs.values()) {
    const killed = c.killedAtStart;
    delete c.killedAtStart;
    if (!killed?.length) continue;
    for (const h of killed) interruptedAtStart.push({ session: c.sessionId, ...h });
    c.chat.push({ project: c.project, agent: c.agent, conv: c.id, role: 'note', t: Date.now(),
      text: `⚠ Ofis yenidən başladı: arxa planda işləyən ${killed.map((h) => h.description || h.agent || 'köməkçi').join(', ')} yarımçıq qaldı. İşləri saxlanılıb — “davam et” yazsanız, qaldıqları yerdən davam edəcəklər.` });
  }
  if (interruptedAtStart.length) save();
  // askedBy olan söhbət boş görünsə də başqa işçinin istəyinə ayrılıb: təkrar istifadə olunmur
  const blank = (c) => !c.running && !c.sessionId && !c.chat.length && !c.queue.length && !c.askedBy;
  function createConv(project, agent = 'main', mode) {
    // boş söhbət artıq varsa, yenisini yaratmırıq (＋ düyməsini bir neçə dəfə basanda siyahı dolmasın)
    const empty = convsOf(project, agent).find(blank);
    if (empty) return empty;
    const now = Date.now();
    const last = convsOf(project, agent).sort((a, b) => b.t - a.t)[0];
    const c = {
      id: newId(), project, agent, title: '', created: now, t: now, sessionId: null, forkAt: null, running: null,
      model: null, mode: MODES.has(mode) ? mode : (last?.mode ?? 'default'), chat: [], queue: [],
    };
    convs.set(convKey(project, agent, c.id), c);
    return c;
  }
  // söhbət id-si verilməyibsə (Rəhbərin verdiyi tapşırıq, köhnə UI): işçinin ən son işlədilən söhbəti
  const conv = (project, agent = 'main', id) => {
    if (id) {
      const c = convs.get(convKey(project, agent, id));
      if (!c) throw new Error('Söhbət tapılmadı');
      return c;
    }
    return convsOf(project, agent).sort((a, b) => b.t - a.t)[0] ?? createConv(project, agent);
  };
  const say = (c, role, text, extra = {}) => {
    const msg = { project: c.project, agent: c.agent, conv: c.id, role, text, t: Date.now(), ...extra };
    c.t = msg.t;
    if (role === 'user' && !c.title && (text || extra.images)) c.title = titleOf(text) || '🖼 Şəkil';
    c.chat.push(msg);
    if (c.chat.length > 200) c.chat.shift();
    broadcast({ type: 'chat', msg });
    save();
  };
  // iş gedərkən yazılan mesaj (steer): pending → Claude-a göndərildi, növbəti addımda oxuyacaq;
  // seen → Claude oxudu; cancelled → Claude-a çatmadı (dayandırıldı)
  const markSteer = (c, uuid, steer) => {
    const msg = uuid && c.chat.find((x) => x.uuid === uuid && x.steer);
    if (!msg || msg.steer === steer || msg.steer === 'seen') return;
    msg.steer = steer;
    broadcast({ type: 'chat-update', project: c.project, agent: c.agent, conv: c.id, uuid, patch: { steer } });
    save();
  };
  // model: sessiyanın həqiqətən işlədiyi model (Claude başlayanda bildirir), yoxsa office.json-dakı standart
  const stateOf = (c) => ({
    project: c.project, agent: c.agent, conv: c.id, title: c.title, created: c.created, t: c.t,
    // running: Claude prosesi işləyir; turn: cavab yazılır; helpers: arxa planda işləyən köməkçilər
    running: !!c.running, turn: !!c.turn, helpers: c.helpers ?? [], hasSession: !!c.sessionId, session: c.sessionId ?? null, mode: c.mode, queued: c.queue.length,
    // c.model: Claude-un son dəfə bildirdiyi model; agent faylı başqa ailə deyirsə (məs. sonnet), növbəti işdə o olacaq
    model: shownModel(c), effort: defaults().effort ?? null,
    // pick: paneldə bu söhbət üçün seçilmiş model (null — agentin öz modeli); ownModel: seçim olmasa işlənəcək model
    pick: c.pick ?? null, ownModel: modelFor(c) ?? defaults().model ?? null,
    // fast: paneldə ⚡ açılıb; fastState/fastWhy: Claude-un bildirdiyi həqiqi vəziyyət (on/off/cooldown və niyə işləmir)
    fast: !!c.fast, fastState: c.fastState ?? null, fastWhy: c.fastWhy ?? null,
    // provider: növbəti mesajın gedəcəyi AI; caps: onun bacardıqları (panel olmayan düymələri gizlədir)
    provider: providerOf(modelOf(c)).id, caps: providerOf(modelOf(c)).caps,
    // kontekst: hər çağırışda yenidən oxunan tokenlər (böyüdükcə hər addım baha olur); compactAt-da sıxışdırılır
    ctx: c.ctx ?? null, compactAt: windowOf(),
    // Claude-un təxmin etdiyi növbəti mesaj (Claude Code-dakı kimi): yazı sahəsində boz placeholder, Tab ilə qəbul
    suggestion: c.suggestion ?? null,
    ...(c.fromTask ? { fromTask: c.fromTask } : {}),
    ...(c.fromSession ? { fromSession: c.fromSession } : {}),
  });
  const publishState = (c) => { save(); broadcast({ type: 'task-state', ...stateOf(c) }); };

  // birbaşa agent sessiyasının hook hadisələrini həmin agentə bağlamaq üçün
  function agentForSession(sessionId) {
    if (!sessionId) return null;
    for (const c of convs.values()) if (c.sessionId === sessionId) return c.agent;
    return null;
  }

  // bu sessiya bitəndə işçinin başqa söhbəti hələ işləyirmi? (onda ofisdə işçi "Working" qalmalıdır)
  function busyElsewhere(sessionId) {
    const c = sessionId && [...convs.values()].find((x) => x.sessionId === sessionId);
    return !!c && convsOf(c.project, c.agent).some((x) => x !== c && x.running);
  }

  // hook hadisələrindən kimin hansı aləti işlətdiyini öyrənirik
  function observe(ev) {
    if (ev.agent_id && ev.agent_type) agentType.set(ev.agent_id, ev.agent_type);
    if (ev.tool_use_id) {
      toolOwner.set(ev.tool_use_id, ev.agent_type ?? 'main');
      if (toolOwner.size > 2000) toolOwner.delete(toolOwner.keys().next().value);
    }
  }

  function describe(tool, input) {
    if (tool === 'Bash') return String(input.command ?? '').slice(0, 300);
    if (input.file_path) return String(input.file_path);
    if (input.url) return String(input.url);
    if (input.pattern) return String(input.pattern);
    return '';
  }

  function ask(c, tool, input, opts) {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const asker = toolOwner.get(opts.toolUseID) ?? (opts.agentID && agentType.get(opts.agentID)) ?? c.agent;
      const req = {
        id,
        project: c.project,
        agent: asker,
        conv: c.id,
        kind: tool === 'AskUserQuestion' ? 'question' : 'permission',
        tool,
        title: opts.title ?? `${tool} istifadə etmək istəyir`,
        detail: describe(tool, input),
        reason: opts.decisionReason,
        defaultToNo: !!opts.defaultToNo,
        questions: tool === 'AskUserQuestion' ? input.questions : undefined,
      };
      pending.set(id, { req, resolve, input, conv: c });
      broadcast({ type: 'ask', req });
      opts.signal?.addEventListener('abort', () => {
        if (!pending.delete(id)) return;
        broadcast({ type: 'ask-closed', id });
        resolve({ behavior: 'deny', message: 'Sorğu ləğv edildi' });
      });
    });
  }

  function answer(id, body) {
    const p = pending.get(id);
    if (!p) return false;
    pending.delete(id);
    if (p.req.kind === 'question') {
      p.resolve({ behavior: 'allow', updatedInput: { ...p.input, answers: body.answers ?? {} } });
      say(p.conv, 'user', Object.values(body.answers ?? {}).join(', '));
    } else if (body.allow) {
      p.resolve({ behavior: 'allow', updatedInput: p.input });
    } else {
      p.resolve({ behavior: 'deny', message: body.message || 'İstifadəçi rədd etdi' });
    }
    broadcast({ type: 'ask-closed', id });
    return true;
  }

  // söhbətdə şəklin özü yox, yalnız kiçik önizləməsi saxlanılır
  // PDF-lər də bu siyahıda gəlir (sənəd bloku): onların önizləməsi yoxdur, adı mesajın mətnində görünür
  const shown = (images) => { const pics = images.filter((i) => i.media_type !== 'application/pdf'); return pics.length ? { images: pics.map((i) => i.thumb) } : {}; };

  // Mesaj Claude-a məzmun blokları ilə gedir (şəkillər + mətn). uuid-ni özümüz veririk: söhbətdə həmin mesaja
  // qayıdanda (rewind) Claude sessiyasında və fayl checkpoint-lərində onu bu id ilə tapırıq.
  const userMessage = (prompt, images, uuid) => ({
    type: 'user',
    uuid,
    parent_tool_use_id: null,
    message: {
      role: 'user',
      content: [
        ...images.map((i) => (i.media_type === 'application/pdf'
          ? { type: 'document', source: { type: 'base64', media_type: i.media_type, data: i.data }, ...(i.name ? { title: i.name } : {}) }
          : { type: 'image', source: { type: 'base64', media_type: i.media_type, data: i.data } })),
        { type: 'text', text: prompt || 'Şəkilə bax.' },
      ],
    },
  });

  // Claude prosesinə mesaj axını. Proses açıq qalır (Claude app-dakı kimi), ta ki cavab bitsin VƏ arxa planda
  // işləyən köməkçi qalmasın. Köməkçi bitəndə Claude onun xəbərini özü alır və eyni sessiyada davam edir;
  // bu arada yazılan mesaj da eyni prosesə gedir.
  function inbox(first) {
    const items = [first];
    let wake = null, closed = false;
    return {
      // axın bağlanıbsa mesaj Claude-a çatmaz: false qaytarır ki, göndərən onu növbəyə salsın
      push(m) { if (closed) return false; items.push(m); wake?.(); return true; },
      close() { closed = true; wake?.(); },
      async *stream() {
        for (;;) {
          while (items.length) yield items.shift();
          if (closed) return;
          await new Promise((r) => { wake = r; });
          wake = null;
        }
      },
    };
  }

  // Dayandırmaq (■) yalnız cari cavabı kəsir: işçinin arxa planda işə saldığı köməkçilər (məs. lead-in
  // backend köməkçisi) işləməyə davam edir. Köməkçinin özünü ayrıca dayandırmaq olar (stopHelper).
  async function run(c, prompt, alreadyShown = false, images = [], uuid = crypto.randomUUID()) {
    const project = getProject(c.project);
    c.suggestion = null; // yeni mesaj getdi: köhnə təklif artıq yersizdir
    if (!alreadyShown) say(c, 'user', prompt, { uuid, ...shown(images) });

    // başqa AI seçilib: onun sessiyası ayrıdır. Yeni sessiya açılır, söhbətin məzmunu birinci mesajla bir dəfə ötürülür
    const provider = providerOf(modelOf(c));
    if (c.sessionId && (c.provider ?? 'claude') !== provider.id) {
      const past = c.chat.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.text && m.uuid !== uuid).slice(-30)
        .map((m) => `${m.role === 'user' ? 'User' : 'You'}: ${m.text.slice(0, 1500)}`).join('\n\n');
      if (past) c.carry = `[Office note: this chat was continued from another AI. What was said so far:\n\n${past.slice(-20_000)}\n\nEnd of the earlier chat.]`;
      c.sessionId = null;
      c.forkAt = null;
      c.interrupted = [];
    }
    c.provider = provider.id;
    // AI hesabı dəyişibsə (Claude app-da çıxış edib başqa hesaba giriş və s.): hesaba bağlı alətlər (Claude in Chrome,
    // claude.ai konnektorları) artıq başqa brauzer və bağlantılar görür. Sizə qeyd, işçiyə bir dəfə qısa xəbər.
    // Yoxlama yerli faylı oxuyur (providers/accounts.mjs), token getmir.
    const acct = provider.id === 'claude' ? claudeAccount() : null;
    let acctNote = '';
    if (acct && c.account && c.account.id !== acct.id) {
      say(c, 'note', `⚠ Claude hesabı dəyişib: ${c.account.label} → ${acct.label}.${acct.accountTools ? ` Claude in Chrome və claude.ai konnektorları (Slack, Gmail...) hesaba bağlıdır: Chrome extension-da da ${acct.label} ilə daxil olun, yoxsa işçi sizin Chrome-u görməyəcək.` : ''} Hesabları ofisin ayarlarındakı “AI hesabları” bölməsində görmək və dəyişmək olar.`);
      acctNote = `[Office note: the AI account changed from ${c.account.label} to ${acct.label} since the last message in this chat. Tools tied to the account (Claude in Chrome, claude.ai connectors) may now see other browsers or connections, or none. If such a tool fails or shows an unexpected browser, do not just say you have no access: name the tool and tell the user it is tied to the AI account, so the Chrome extension (or connector) must be signed in to ${acct.label}.]\n\n`;
    }
    if (acct) c.account = { id: acct.id, label: acct.label };
    // yeni söhbətdə sessiya id-sini özümüz veririk ki, ilk hook hadisəsi də düzgün agentə bağlansın
    const fresh = !c.sessionId;
    // əvvəlki mesaja qayıdılıbsa: köhnə sessiya həmin nöqtəyə qədər götürülür və yeni sessiya kimi davam edir
    const fork = !fresh && c.forkAt ? { from: c.sessionId, at: c.forkAt } : null;
    if (fresh || fork) c.sessionId = crypto.randomUUID();
    // fork: köhnə sessiyanın sub-agentləri (məs. limitə düşüb dayanan işçi) yeni sessiyada da davam etdirilə bilsin
    if (fork) { try { inheritSubagents(fork.from, c.sessionId); } catch {} }
    // ofis bağlananda yarımçıq qalan köməkçilər: Claude bilmir ki, onlar öldü — növbəti mesajla deyirik
    const lost = c.interrupted ?? [];
    const note = lost.length ? `[Office note: the office app restarted while these background agents were running, so they were stopped mid-task. Their work so far is saved. To continue one from where it stopped, use SendMessage with its id (do not start a new agent):\n${lost.map((h) => `- ${h.id}${h.agent ? ` (${h.agent})` : ''}: ${h.description}`).join('\n')}]\n\n` : '';
    const carried = c.carry ?? null;
    const input = inbox(userMessage((carried ? `${carried}\n\n` : '') + acctNote + note + prompt, images, uuid));
    const role = project.office ? { body: '', effort: null } : agentPrompt(project.id, c.agent);
    const q = provider.query({
      prompt: input.stream(),
      options: {
        cwd: project.path,
        ...(fresh ? { sessionId: c.sessionId }
          : fork ? { resume: fork.from, resumeSessionAt: fork.at, forkSession: true, sessionId: c.sessionId }
            : { resume: c.sessionId }),
        // Claude-un etdiyi fayl dəyişiklikləri yadda saxlanılır ki, söhbətdə geri qayıdanda onlar da geri qaytarılsın
        enableFileCheckpointing: true,
        // dayandıranda arxa plan köməkçiləri ölmür (onları ayrıca dayandırmaq olur)
        perTaskStopAffordance: true,
        // hər cavabdan sonra Claude növbəti mesajı təxmin edir (prompt_suggestion, result-dan sonra gəlir; ilk turda yoxdur)
        promptSuggestions: true,
        // ofisin öz söhbətləri (Rəhbər) layihə agenti deyil: təlimatı sessionOptions verir
        // Layihə işçiləri: Claude Code-un tam təlimatı, sonunda agentin öz faylı (agentPrompt-a bax)
        ...(!project.office ? { systemPrompt: { type: 'preset', preset: 'claude_code', ...(role.body ? { append: role.body } : {}) } } : {}),
        permissionMode: c.mode,
        canUseTool: (tool, input, opts) => ask(c, tool, input, opts),
        // Claude olmayan provayderlər üçün: işçinin təlimatı, adı və ofis hadisələri (Claude-da bunu systemPrompt və hook-lar edir)
        ...(provider.id !== 'claude' ? {
          instructions: [identityOf(project, c.agent), role.body].filter(Boolean).join('\n\n'),
          agentName: `${project.id}-${c.agent}`,
          ...(project.office ? {} : { onHook: (ev) => onHook({ ...ev, cwd: project.path, ...(c.agent !== 'main' ? { agent_type: c.agent } : {}) }) }),
        } : {}),
        ...(modelOf(c) ? { model: modelOf(c) } : {}),
        // uzun söhbət sıxışdırma pəncərəsində (office.json → "compactWindow", indi 250k) avtomatik sıxışdırılır: hər addım bütün konteksti yenidən oxuyur, 1M-lik söhbət çox baha başa gəlir
        // ofisin öz söhbətlərinə (Rəhbər) yalnız öz alətləri lazımdır: hesabın claude.ai konnektorları
        // (Slack, Gmail, Figma...) yüklənsə, hər addımda ~100k token əlavə oxunur
        settings: { autoCompactWindow: windowOf(), ...(project.office ? { disableClaudeAiConnectors: true } : {}), ...(c.fast ? { fastMode: true } : {}) },
        ...(project.office ? { strictMcpConfig: true } : {}),
        ...((defaults().effort ?? role.effort) ? { effort: defaults().effort ?? role.effort } : {}),
        // Claude in Chrome (sizin Chrome brauzeriniz): terminaldakı "claude --chrome" kimi — hər söhbətdə, Rəhbər və köməkçi də daxil.
        // office.json → "chrome": false ilə söndürülür
        ...(defaults().chrome !== false ? { extraArgs: { chrome: null }, hooks: chromeTabHooks() } : {}),
        ...sessionOptions(c, project),
      },
    });
    c.running = q;
    c.live = input;
    c.turn = true;
    c.helpers = [];
    c.stopping = false;
    publishState(c);
    // ofis Rəhbərinin sessiyasında hook yoxdur: başlanğıc və sonu ofisə özümüz bildiririk ki, Rəhbər canlansın.
    // Agent sessiyası "Stop" hook-u ilə bitir, amma dayandıranda və ya xətada Claude o hook-u işə salmır —
    // onda da sonu özümüz bildiririk ki, işçi "Working" vəziyyətində ilişib qalmasın.
    const sessionId = c.sessionId;
    const signal = (hook, extra = {}) => broadcast({ type: 'event', ev: {
      hook, project: project.id, session_id: sessionId, ...(c.agent !== 'main' ? { agent_type: c.agent } : {}), t: Date.now(), ...extra,
    } });
    const busy = () => (convsOf(c.project, c.agent).some((x) => x !== c && x.running) ? { busy: true } : {});
    const lead = project.office && c.agent === 'main'; // ofis hadisələri Rəhbəri canlandırır
    if (lead) signal('UserPromptSubmit', { prompt: prompt.slice(0, 400) });

    // /goal dövrəsi qoruyucusu: bu cavabda ardıcıl neçə Claude mesajı alətsiz bitdi (SDK active_goal göndərmir:
    // eyni cavabın içində alətsiz mesajın ardınca yenə Claude mesajı gəlirsə, onu Stop hook geri qaytarıb)
    let goalIdle = 0, goalMsg = null;
    let authFailed = false;
    // cavab bitdi və köməkçi qalmadı: bir az gözləyib prosesi bağlayırıq (köməkçinin xəbəri yeni cavab başlada bilər)
    let closeTimer = null;
    // təklif result-dan bir az sonra gəlir: proses o vaxta qədər açıq qalır (ən çox SUGGEST_WAIT ms)
    let suggestUntil = 0;
    const maybeClose = () => {
      clearTimeout(closeTimer);
      if (c.turn || c.helpers.length || c.queue.length) return;
      const wait = Math.max(1500, suggestUntil - Date.now());
      closeTimer = setTimeout(() => { if (!c.turn && !c.helpers.length && !c.queue.length) input.close(); }, wait);
    };
    // mesaj eyni prosesə gedir. Cavab yazılırsa, Claude onu növbəti addımda (alət çağırışından sonra) cavabın
    // içində oxuyur — terminaldakı Claude Code kimi; cavab yoxdursa, yeni cavab başlayır.
    c.send = (next) => {
      clearTimeout(closeTimer);
      suggestUntil = 0;
      goalIdle = 0; // yeni mesaj: goal dövrəsi sayğacı sıfırdan
      if (c.suggestion) c.suggestion = null; // publishState aşağıda
      if (!input.push(userMessage(next.prompt, next.images, next.uuid))) {
        c.queue.push(next); // proses bağlanır: mesaj növbəti prosesdə gedəcək (finally)
        return;
      }
      if (lead && !c.turn) signal('UserPromptSubmit', { prompt: next.prompt.slice(0, 400) });
      c.turn = true;
      publishState(c);
    };

    // cavab bitəndə "hansı fayllar dəyişdi" kartı (işçinin özü və köməkçilərinin Edit/Write-ları)
    const changes = createChangeTracker(project.path);
    const showChanges = () => {
      const files = changes.take();
      if (files.length) say(c, 'changes', '', { files });
    };

    const breakGoalLoop = async () => {
      c.stopping = true;
      const r = await q.interrupt({ cancelQueued: true }).catch(() => null);
      for (const uuid of r?.cancelled ?? []) markSteer(c, uuid, 'cancelled');
      // dayandırmaq goal-u silmir: növbəti mesajda dövrə yenidən başlayardı. "/goal clear" dayandırılmış cavabdan sonra gedir
      c.queue.unshift({ prompt: '/goal clear', images: [], uuid: crypto.randomUUID() });
      say(c, 'note', `⚠ /goal dövrəyə düşdü: işçi ${goalIdle} dəfə ardıcıl heç nə etmədən cavabı bitirmək istədi, goal yoxlayıcısı isə hər dəfə “şərt ödənməyib” deyib geri qaytardı (şərti işçi özü ödəyə bilmir). Dövrə dayandırıldı və goal silindi — lazımdırsa, işçinin özünün yoxlaya biləcəyi şərtlə /goal-u yenidən yazın.`);
    };

    let stoppedLast = false; // son cavab ■ ilə dayandırıldı
    let started = false; // Claude sessiyanı açdı (dayandırılsa da, növbəti mesaj eyni söhbətdə davam edir)
    try {
      for await (const m of q) {
        if ((m.type === 'assistant' || m.type === 'user') && !started) {
          started = true;
          if (fork) { c.forkAt = null; save(); } // fork alındı: növbəti mesaj yeni sessiyada adi qaydada davam edir
          if (lost.length) { c.interrupted = c.interrupted.filter((h) => !lost.includes(h)); save(); }
          if (carried && c.carry === carried) { c.carry = null; save(); }
        }
        if (m.session_id && m.session_id !== c.sessionId) { c.sessionId = m.session_id; save(); }
        changes.observe(m);
        // fast mode-un həqiqi vəziyyəti (init və result-da gəlir): açılmayıbsa, panel səbəbini göstərir
        if ('fast_mode_state' in m && (m.fast_mode_state !== c.fastState || (m.fast_mode_disabled_reason ?? null) !== c.fastWhy)) {
          c.fastState = m.fast_mode_state ?? null;
          c.fastWhy = m.fast_mode_disabled_reason ?? null;
          publishState(c);
        }
        if (m.type === 'system' && m.subtype === 'init') {
          if (m.model && m.model !== c.model) c.model = m.model;
          // köməkçinin xəbəri gəldi və Claude özü yeni cavaba başladı
          if (!c.turn) { clearTimeout(closeTimer); c.turn = true; }
          publishState(c);
        } else if (m.type === 'system' && m.subtype === 'background_tasks_changed') {
          c.helpers = (m.tasks ?? []).filter((x) => !x.ambient)
            .map((x) => ({ id: x.task_id, type: x.task_type, agent: x.subagent_type ?? null, description: String(x.description ?? '').slice(0, 120) }));
          publishState(c);
          maybeClose();
        } else if (m.type === 'system' && m.subtype === 'compact_boundary') {
          const pre = m.compact_metadata?.pre_tokens;
          say(c, 'note', `Söhbət sıxışdırıldı${pre ? ` (${Math.round(pre / 1000)}k token)` : ''} · köhnə hissənin xülasəsi saxlanıldı`);
          c.ctx = null;
          publishState(c);
        } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
          const u = m.message?.usage;
          if (u) {
            const ctx = (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0);
            if (ctx && Math.abs(ctx - (c.ctx ?? 0)) >= 2000) { c.ctx = ctx; publishState(c); }
          }
          const text = m.message.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
          // girişin vaxtı bitib və ya hesabdan çıxılıb: Claude bunu ingiliscə "cavab" kimi yazır, sonra proses kod 1 ilə çıxır
          if (AUTH_ERRORS.has(m.error)) { authFailed = true; say(c, 'error', AUTH_TEXT); }
          else if (text) say(c, 'assistant', text);
          // SDK bir Claude mesajının bloklarını ayrı-ayrı göndərə bilər (eyni message.id): id-yə görə sayırıq
          if (m.message.content.some((b) => b.type === 'tool_use')) { goalIdle = 0; goalMsg = null; }
          else if (m.message.id && m.message.id !== goalMsg) {
            goalMsg = m.message.id;
            if (++goalIdle >= GOAL_IDLE_LIMIT && !c.stopping) await breakGoalLoop();
          }
        } else if (m.type === 'prompt_suggestion') {
          // cavab bitəndən sonra gəlir; bu arada istifadəçi yeni mesaj yazıbsa, artıq yersizdir
          suggestUntil = 0;
          if (!c.turn && !c.queue.length) {
            const text = String(m.suggestion ?? '').trim();
            c.suggestion = text ? text.slice(0, 500) : null;
            publishState(c);
          }
          maybeClose();
        } else if (m.type === 'command_lifecycle') {
          // iş gedərkən yazılan mesajın taleyi: Claude onu oxudu (started) və ya ləğv olundu
          if (m.state === 'started') markSteer(c, m.command_uuid, 'seen');
          else if (m.state === 'cancelled') markSteer(c, m.command_uuid, 'cancelled');
        } else if (m.type === 'result') {
          // bir cavab bitdi (proses köməkçilər üçün açıq qala bilər).
          // Cavabın içinə düşməyən mesaj varsa (Claude alət çağırmadan bitirdi), Claude onu dərhal yeni cavabda oxuyur.
          const more = m.queued_turn_count > 0 && !c.stopping;
          goalIdle = 0; goalMsg = null; // cavab bitdi: goal dövrəsi sayğacı yeni cavabda sıfırdan
          showChanges();
          stoppedLast = c.stopping;
          if (c.stopping) {
            say(c, 'note', c.helpers.length ? 'Cavab dayandırıldı · arxa plan köməkçiləri işləməyə davam edir' : 'Tapşırıq dayandırıldı');
            signal('Stop', { stopped: true, ...(c.helpers.length ? { spare: true } : {}), ...busy() });
          } else if (m.subtype !== 'success') {
            say(c, 'error', `Tapşırıq xəta ilə bitdi (${m.subtype})`);
            signal('Stop', { stopped: true, ...busy() });
          } else if (lead && !more) signal('Stop', busy());
          const wasStopped = c.stopping;
          c.stopping = false;
          for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'Cavab bitdi' });
          if (more) { publishState(c); continue; }
          const wasReply = !!c.replyTo; // başqa işçiyə cavabdır: istifadəçi üçün təklif lazım deyil
          // başqa işçinin sualı idi: cavabı (son mesajı) ona qaytarırıq, bir dəfə
          if (c.replyTo) {
            const r = c.replyTo;
            c.replyTo = null;
            save();
            const ok = !wasStopped && m.subtype === 'success';
            const text = ok ? ([...c.chat].reverse().find((x) => x.role === 'assistant')?.text ?? '') : '';
            try { onReply(r, { ok, stopped: wasStopped, text, from: c }); } catch (e) { console.error(`✖ Cavab qaytarılmadı: ${e.message}`); }
          }
          c.turn = false;
          // uğurla bitən cavabdan sonra təklif gələ bilər: proses onu gözləyir
          if (!wasStopped && m.subtype === 'success' && !wasReply && provider.caps.suggestions) suggestUntil = Date.now() + SUGGEST_WAIT;
          const next = c.queue.shift();
          if (next) c.send(next);
          else { publishState(c); maybeClose(); }
        }
      }
    } catch (e) {
      // dayandıranda SDK da xəta atır, dayandırılmış proses bağlananda da Claude kod 1 ilə çıxır:
      // bu, sizin əmrinizdir, xəta deyil
      if (!c.stopping && !authFailed && !(stoppedLast && !c.turn)) say(c, 'error', e.plain ? e.message : `${provider.label} işə düşmədi: ${e.message}`);
      if (fresh && !started) c.sessionId = null; // sessiya heç başlamayıbsa, növbəti dəfə yenisi açılsın
    } finally {
      clearTimeout(closeTimer);
      showChanges();
      if (fork && !started) c.sessionId = fork.from; // fork alınmadı: qayıdış nöqtəsi qalır, növbəti dəfə yenə cəhd olunur
      // proses köməkçilər işləyərkən bitdi (xəta): onlar yarımçıq qaldı, növbəti mesajda Claude-a deyilir
      if (c.helpers.length && !c.stopping) {
        c.interrupted = mergeHelpers(c.interrupted, c.helpers);
        say(c, 'note', `⚠ ${c.helpers.map((h) => h.description || h.agent || 'köməkçi').join(', ')} yarımçıq qaldı. “davam et” yazsanız, qaldığı yerdən davam edəcək.`);
      }
      // proses cavabın ortasında bitdi (xəta, bağlandı): işçi "Working" vəziyyətində ilişib qalmasın
      if (c.turn || c.helpers.length) {
        if (c.stopping) say(c, 'note', 'Tapşırıq dayandırıldı');
        signal('Stop', { stopped: true, ...busy() });
      }
      c.stopping = false;
      c.running = null;
      c.live = null;
      c.send = null;
      c.turn = false;
      c.helpers = [];
      for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'Tapşırıq bitdi' });
      // proses bitdi, amma Claude-un hələ oxumadığı mesaj qaldı: o, Claude-a çatmadı
      for (const msg of c.chat) if (msg.steer === 'pending') markSteer(c, msg.uuid, 'cancelled');
      publishState(c);
      // proses bağlananda növbədə qalmış mesaj: eyni söhbətdə yeni proses
      const next = c.queue.shift();
      if (next) run(c, next.prompt, true, next.images, next.uuid);
    }
  }

  // Bu funksiya əlavə olunmazdan əvvəl göndərilmiş mesajlarda uuid yoxdur: onları Claude sessiyasının tarixçəsində
  // mətnə görə (sıra ilə) tapıb uuid-ni bərpa edirik ki, köhnə mesajlara da qayıtmaq olsun.
  const promptText = (message) => {
    const content = message?.content;
    if (typeof content === 'string') return content.trim();
    if (!Array.isArray(content) || content.some((b) => b.type === 'tool_result')) return null;
    return content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
  };
  async function backfillUuids() {
    for (const c of convs.values()) {
      if (!c.sessionId || c.running || (c.provider ?? 'claude') !== 'claude' || !c.chat.some((m) => m.role === 'user' && !m.uuid && m.text)) continue;
      const project = getProject(c.project);
      if (!project?.path) continue;
      let chain;
      try { chain = await PROVIDERS.claude.sessionMessages(c.sessionId, { dir: project.path }); } catch { continue; }
      const prompts = chain.filter((m) => m.type === 'user' && !m.parent_tool_use_id).map((m) => ({ uuid: m.uuid, text: promptText(m.message) })).filter((p) => p.text);
      let j = 0, changed = false;
      for (const m of c.chat) {
        if (m.role !== 'user') continue;
        if (m.uuid) { const k = prompts.findIndex((p) => p.uuid === m.uuid); if (k >= 0) j = k + 1; continue; }
        const want = (m.text || 'Şəkilə bax.').trim();
        const k = prompts.findIndex((p, idx) => idx >= j && p.text === want);
        if (k < 0) continue;
        m.uuid = prompts[k].uuid;
        j = k + 1;
        changed = true;
      }
      if (changed) {
        save();
        broadcast({ type: 'chat-reset', project: c.project, agent: c.agent, conv: c.id, chat: c.chat });
      }
    }
  }
  setTimeout(() => backfillUuids().catch((e) => console.error('✖ Köhnə mesajların id-ləri bərpa olunmadı:', e.message)), 1500);

  // ---------- əvvəlki mesaja qayıtmaq (rewind) ----------
  // Claude Code-dakı kimi: söhbəti seçilmiş mesajdan əvvələ qaytarmaq və/və ya Claude-un o vaxtdan bəri
  // fayllarda etdiyi dəyişiklikləri geri almaq. Bash ilə edilən dəyişiklikləri Claude izləmir, onlar qalır.
  function rewindTarget(projectId, agent, convId, uuid) {
    const c = convId ? convs.get(convKey(projectId, agent, convId)) : null;
    const i = c && uuid ? c.chat.findIndex((m) => m.role === 'user' && m.uuid === uuid) : -1;
    if (i < 0) throw new Error('Bu mesaja qayıtmaq olmur');
    return { c, i, project: getProject(c.project) };
  }

  // işçi işləyərkən qayıtmaq: əvvəl hər şeyi (cavabı, köməkçiləri, növbəni) dayandırıb prosesin bağlanmasını gözləyirik —
  // Claude sessiyası və fayllar sabitləşməmiş geri qaytarmaq olmaz
  async function haltConv(c) {
    const q = c.running;
    if (!q) return;
    c.queue = [];
    c.stopping = true;
    if (c.turn) {
      const r = await q.interrupt({ cancelQueued: true }).catch(() => null);
      for (const uuid of r?.cancelled ?? []) markSteer(c, uuid, 'cancelled');
    }
    await Promise.all((c.helpers ?? []).map((h) => q.stopTask(h.id).catch(() => {})));
    try { c.live?.close(); } catch {}
    const settled = async (ms) => {
      for (const t = Date.now(); c.running === q && Date.now() - t < ms;) await new Promise((r) => setTimeout(r, 100));
      return c.running !== q;
    };
    if (await settled(15_000)) return;
    try { q.close(); } catch {}
    if (!(await settled(5_000))) throw new Error('Tapşırıq dayanmadı, bir az sonra yenidən cəhd edin');
  }

  async function rewindFiles(c, project, uuid, dryRun) {
    if (!c.sessionId) return { canRewind: false, error: 'Sessiya yoxdur' };
    return sessionProvider(c).rewindFiles({ sessionId: c.sessionId, cwd: project.path, uuid, dryRun });
  }

  async function rewindPreview(projectId, agent, convId, uuid) {
    const { c, project } = rewindTarget(projectId, agent, convId, uuid);
    const r = await rewindFiles(c, project, uuid, true);
    const root = `${project.path.replace(/\/+$/, '')}/`;
    return {
      running: !!c.running, // işçi işləyir: qayıtmaq onu dayandıracaq (fayl siyahısı o ana qədərdir)
      canRewind: !!r.canRewind,
      error: r.canRewind ? undefined : r.error,
      files: (r.filesChanged ?? []).map((f) => (f.startsWith(root) ? f.slice(root.length) : f)),
      insertions: r.insertions ?? 0,
      deletions: r.deletions ?? 0,
    };
  }

  async function rewind(projectId, agent, convId, uuid, { code = false, conversation = false } = {}) {
    let { c, i, project } = rewindTarget(projectId, agent, convId, uuid);
    if (!code && !conversation) throw new Error('Nəyi geri qaytaraq: söhbəti, kodu, yoxsa hər ikisini?');
    if (c.running) {
      await haltConv(c);
      i = c.chat.findIndex((m) => m.role === 'user' && m.uuid === uuid); // dayananda söhbətə qeyd düşə bilər
      if (i < 0) throw new Error('Bu mesaja qayıtmaq olmur');
    }
    const msg = c.chat[i];

    // söhbət: Claude sessiyasında bu mesajdan əvvəlki son yazı — növbəti mesaj oradan davam edəcək.
    // Fayllara toxunmazdan əvvəl yoxlayırıq ki, yarımçıq qayıdış olmasın.
    let forkAt = null;
    if (conversation && c.sessionId) {
      const chain = await sessionProvider(c).sessionMessages(c.sessionId, { dir: project.path });
      const at = chain.findIndex((m) => m.uuid === uuid);
      if (at < 0) throw new Error('Claude bu mesajı sessiyada tapmadı, söhbəti geri qaytarmaq olmur');
      forkAt = at > 0 ? chain[at - 1].uuid : null;
    }

    let files = 0;
    if (code) {
      const preview = await rewindFiles(c, project, uuid, true);
      if (!preview.canRewind) throw new Error(`Fayllar geri qaytarılmadı: ${preview.error ?? 'naməlum xəta'}`);
      files = preview.filesChanged?.length ?? 0;
      if (files) {
        const r = await rewindFiles(c, project, uuid, false);
        if (!r.canRewind) throw new Error(`Fayllar geri qaytarılmadı: ${r.error ?? 'naməlum xəta'}`);
      }
    }

    const short = (msg.text || '🖼').replace(/\s+/g, ' ').slice(0, 60);
    const filesNote = code ? (files ? `${files} fayl geri qaytarıldı` : 'fayllarda dəyişiklik yox idi') : 'fayllar olduğu kimi qaldı';
    if (conversation) {
      if (forkAt) c.forkAt = forkAt;
      else { c.sessionId = null; c.forkAt = null; } // ilk mesaja qayıdıldı: söhbət sıfırdan başlayır
      c.queue = [];
      c.chat = c.chat.slice(0, i);
      broadcast({ type: 'chat-reset', project: c.project, agent: c.agent, conv: c.id, chat: c.chat });
      say(c, 'note', `↩ Söhbət “${short}” mesajından əvvələ qaytarıldı · ${filesNote}`);
      publishState(c);
    } else {
      say(c, 'note', `↩ “${short}” mesajından bəri edilən dəyişikliklər geri alındı · ${filesNote} · söhbət olduğu kimi qaldı`);
    }

    return { prompt: msg.text ?? '', files };
  }

  return {
    // servis dayananda gözləyən yazını dərhal diskə yazır (yoxsa son 0,4 saniyədəki dəyişiklik itir)
    flush() { clearTimeout(saveTimer); saveNow?.(); },
    observe,
    agentForSession,
    interruptedAtStart,
    // bu sessiyanın işlədiyi model (ötürülmüş tapşırığın sub-agenti, öz modeli yoxdursa, bunu miras alır)
    modelOfSession(sessionId) {
      for (const c of convs.values()) if (sessionId && c.sessionId === sessionId) return c.model ?? null;
      return null;
    },
    // ötürülmüş tapşırığın (sub-agentin) sahibi: transkripti hansı söhbətin sessiyasındadırsa (ən son işlənən)
    ownerOf(toolUseId) {
      for (const c of [...convs.values()].filter((x) => x.sessionId).sort((a, b) => b.t - a.t)) {
        const agentId = agentIdIn(c.sessionId, toolUseId);
        if (agentId) return { project: c.project, agent: c.agent, conv: c.id, agentId };
      }
      return null;
    },
    // convId yoxdursa: işçinin ən son söhbəti (Rəhbərin verdiyi tapşırıq da ora düşür)
    // display: söhbətdə göstərilən mətn (Claude-a gedən prompt-dan fərqli ola bilər)
    // extra: mesajın söhbətdəki əlavə sahələri (məs. { relay: 'Ada' } — sub-agentə ötürülən mesaj, ötürənin özünə deyil)
    start(projectId, agent, prompt, mode, images = [], convId, display = prompt, extra = {}) {
      if (!getProject(projectId)) throw new Error('Layihə tapılmadı');
      const c = conv(projectId, agent, convId);
      if (MODES.has(mode)) c.mode = mode;
      const uuid = crypto.randomUUID();
      if (c.running && c.send) {
        // Proses işləyir: mesaj dərhal eyni prosesə gedir. Cavab yazılırsa, Claude onu növbəti addımda oxuyur
        // ("dayan", "başqa cür et" — terminaldakı Claude Code kimi). Yalnız köməkçilər işləyirsə, yeni cavab başlayır.
        say(c, 'user', display, { uuid, ...extra, ...(c.turn ? { steer: 'pending' } : {}), ...shown(images) });
        // Cavabın ortasında oxunan mesajı Claude çox vaxt "sonra baxaram" deyə kənara qoyur və sual cavabsız qalır.
        // Ona görə mesaja təlimat əlavə edirik (söhbətdə görünmür): sual/xahiş dərhal, növbəti alətdən əvvəl cavablansın.
        c.send({ prompt, images, uuid });
        return { queued: false, steer: !!c.turn, conv: c.id };
      }
      if (c.running) {
        // proses hələ başlayır (nadir hal): mesaj növbəyə düşür və cavab bitən kimi eyni söhbətdə göndərilir
        c.queue.push({ prompt, images, uuid });
        say(c, 'user', display, { uuid, ...extra, queued: true, ...shown(images) });
        publishState(c);
        return { queued: true, conv: c.id };
      }
      say(c, 'user', display, { uuid, ...extra, ...shown(images) });
      run(c, prompt, true, images, uuid); // arxa planda gedir, nəticələr canlı axınla gəlir
      return { queued: false, conv: c.id };
    },
    rewindPreview,
    rewind,
    answer,
    busyElsewhere,
    // cari cavabı dayandırır; arxa plan köməkçiləri işləməyə davam edir.
    // Cavab yoxdursa (yalnız köməkçilər işləyir) — köməkçiləri dayandırır.
    async stop(projectId, agent, convId) {
      const c = convId ? convs.get(convKey(projectId, agent, convId)) : null;
      if (!c) return;
      c.queue = []; // dayandıranda növbədəki mesajlar da ləğv olunur
      if (!c.running) return;
      if (c.turn) {
        c.stopping = true;
        // Claude-un hələ oxumadığı mesajlar da ləğv olunur (■ — hər şeyi dayandırır)
        const r = await c.running.interrupt({ cancelQueued: true }).catch(() => null);
        for (const uuid of r?.cancelled ?? []) markSteer(c, uuid, 'cancelled');
      } else {
        await Promise.all((c.helpers ?? []).map((h) => c.running?.stopTask(h.id).catch(() => {})));
      }
    },
    // bir arxa plan köməkçisini dayandırmaq
    async stopHelper(projectId, agent, convId, taskId) {
      const c = convId ? convs.get(convKey(projectId, agent, convId)) : null;
      if (!c?.running || !(c.helpers ?? []).some((h) => h.id === taskId)) return false;
      await c.running.stopTask(taskId).catch(() => {});
      return true;
    },
    convExists: (projectId, agent, convId) => !!convId && convs.has(convKey(projectId, agent, convId)),
    // bu söhbətin növbəti cavabı başqa işçiyə qaytarılacaq (ask_teammate)
    setReplyTo(projectId, agent, convId, replyTo) {
      const c = convs.get(convKey(projectId, agent, convId));
      if (!c) return;
      c.replyTo = replyTo;
      save();
    },
    // ask_teammate: soruşanın bu söhbətindən əvvəl də istək gəlibsə, o söhbət davam edir (yeni tapşırıq kimi açılmır);
    // yoxdursa (və ya istifadəçi onu silib), yeni söhbət açılır. { conv, followUp }
    teammateConv(projectId, agent, from) {
      if (!getProject(projectId)) throw new Error('Layihə tapılmadı');
      const prev = convsOf(projectId, agent)
        .filter((c) => c.askedBy?.agent === from.agent && c.askedBy?.conv === from.conv)
        .sort((a, b) => b.t - a.t)[0];
      if (prev) return { conv: prev.id, followUp: true };
      // geri dönüş: soruşanın bu söhbəti elə bu işçinin istəyi ilə açılıbsa (lead marketinqdən istədi, marketinq lead-ə yazır),
      // mesaj işçinin istəyi göndərdiyi söhbətə qayıdır — o söhbətin konteksti çox şişməyibsə və o, başqasına cavab gözləmirsə
      const src = convs.get(convKey(projectId, from.agent, from.conv));
      const back = src?.askedBy?.agent === agent ? convs.get(convKey(projectId, agent, src.askedBy.conv)) : null;
      if (back && (back.ctx ?? 0) < windowOf() * BACK_SHARE && (!back.replyTo || back.replyTo.agent === from.agent)) {
        return { conv: back.id, followUp: true, back: true };
      }
      const c = createConv(projectId, agent);
      c.askedBy = { agent: from.agent, conv: from.conv };
      save();
      publishState(c);
      return { conv: c.id, followUp: false };
    },
    // ötürülmüş tapşırıq artıq işçinin öz söhbəti kimi açılıbsa, həmin söhbət
    convForTask(taskId) {
      for (const c of convs.values()) if (taskId && c.fromTask === taskId) return c.id;
      return null;
    },
    // ötürülmüş tapşırığı işçinin öz söhbəti edir: sessionId — sub-agentin transkriptindən köçürülmüş sessiya,
    // chat — paneldə görünən keçmiş, note — Claude-a növbəti mesajla bir dəfə deyilən izah
    // köhnə söhbət (Claude sessiyası) ofisdə artıq nişan kimi açıqdırsa, həmin söhbət
    convForSession(projectId, agent, session) {
      for (const c of convsOf(projectId, agent)) if (session && (c.sessionId === session || c.fromSession === session)) return c.id;
      return null;
    },
    adoptTask(projectId, agent, { taskId = null, fromSession = null, title, sessionId, chat, note }) {
      if (!getProject(projectId)) throw new Error('Layihə tapılmadı');
      const c = createConv(projectId, agent);
      Object.assign(c, { title: titleOf(title) || 'Tapşırıq', sessionId, fromTask: taskId, fromSession, carry: note ?? null });
      c.chat = chat.map((m) => ({ ...m, project: c.project, agent: c.agent, conv: c.id }));
      c.t = c.chat.at(-1)?.t ?? Date.now();
      c.ctx = lastContext(sessionId);
      publishState(c);
      broadcast({ type: 'chat-reset', project: c.project, agent: c.agent, conv: c.id, chat: c.chat });
      return { conv: c.id };
    },
    // söhbətin modelini dəyişmək (məs. Fable): növbəti mesajdan işlənir; null — agentin öz modelinə qayıdır
    setModel(projectId, agent, convId, model) {
      if (model != null && !(/^claude-(fable|opus|sonnet|haiku)-[\w.-]{1,30}$/.test(model) || (model.includes('/') && MODEL_RE.test(model)))) throw new Error('Belə model yoxdur');
      const c = conv(projectId, agent, convId);
      if ((c.pick ?? null) === (model ?? null)) return { conv: c.id };
      c.pick = model ?? null;
      const name = modelOf(c) ?? 'standart model';
      say(c, 'note', `🧠 Model: ${name}${model ? '' : ' (işçinin öz modeli)'}${c.running ? ' — cari iş bitəndən sonra, növbəti mesajdan' : ' — növbəti mesajdan'}`);
      publishState(c);
      return { conv: c.id };
    },
    // ⚡ fast mode (Claude Code-dakı /fast kimi): işləyən söhbətdə dərhal, yoxsa növbəti mesajdan
    async setFast(projectId, agent, convId, on) {
      const c = conv(projectId, agent, convId);
      on = !!on;
      if (!!c.fast === on) return { conv: c.id };
      c.fast = on;
      if (c.running) await c.running.applyFlagSettings({ fastMode: on ? true : null }).catch((e) => say(c, 'note', `⚠ Fast mode dəyişmədi: ${e.message}`));
      say(c, 'note', on ? '⚡ Fast mode açıldı' : 'Fast mode bağlandı');
      save();
      publishState(c);
      return { conv: c.id };
    },
    // yeni söhbət: köhnələr silinmir, siyahıda qalır
    newConv(projectId, agent, mode) {
      if (!getProject(projectId)) throw new Error('Layihə tapılmadı');
      const c = createConv(projectId, agent, mode);
      publishState(c);
      return { conv: c.id };
    },
    // söhbəti silmək (ayrıca, təsdiqlə): Claude onu artıq xatırlamır, fayllara toxunulmur
    removeConv(projectId, agent, convId) {
      const k = convKey(projectId, agent, convId);
      const c = convs.get(k);
      if (!c) return;
      if (c.running) throw new Error('Əvvəlcə tapşırığı dayandırın');
      for (const [id, p] of pending) if (p.conv === c) answer(id, { allow: false, message: 'Söhbət silindi' });
      convs.delete(k);
      save();
      broadcast({ type: 'conv-removed', project: c.project, agent: c.agent, conv: c.id });
    },
    snapshot() {
      return {
        chats: Object.fromEntries([...convs].map(([k, c]) => [k, c.chat])), // açar: "layihə:agent#söhbət"
        states: [...convs.values()].map(stateOf),
        asks: [...pending.values()].map((p) => p.req),
      };
    },
  };
}
