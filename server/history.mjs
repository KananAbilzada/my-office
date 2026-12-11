// Hər agentin tapşırıq tarixçəsi: kim verib, nə verilib, necə bitib.
// Hook hadisələrindən qurulur, ona görə terminaldan, paneldən və Rəhbərin ötürdüyü tapşırıqların hamısını tutur.
//
//   source: "user"  — tapşırığı siz vermisiniz (terminal və ya panel)
//           "main"  — Rəhbər ötürüb
//           "<agent>" — başqa agent ötürüb
import fs from 'node:fs';
import crypto from 'node:crypto';
import { toolUseIdOf } from './agentlog.mjs';

const MAX = 1000;

/** Claude Code-un arxa plan sub-agenti bitəndə sessiyaya göndərdiyi xəbər: <task-notification>…<tool-use-id>…<status>… */
export function taskNotification(prompt) {
  if (!/^\s*<task-notification\b/.test(prompt ?? '')) return null;
  const toolUseId = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(prompt)?.[1]?.trim() ?? null;
  const status = /<status>([^<]+)<\/status>/.exec(prompt)?.[1]?.trim() ?? 'completed';
  // bitmə xəbərinin qısa izahı (xəta ilə bitəndə səbəbi: limit, API xətası...)
  const summary = /<summary>([\s\S]*?)<\/summary>/.exec(prompt)?.[1]?.trim() ?? null;
  const taskId = /<task-id>([^<]+)<\/task-id>/.exec(prompt)?.[1]?.trim() ?? null;
  return { toolUseId, taskId, ok: status === 'completed', summary };
}

export function createHistory({ file, broadcast }) {
  let items = [];
  try { items = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}

  let timer, pending = false;
  const save = () => {
    clearTimeout(timer);
    pending = true;
    timer = setTimeout(() => {
      pending = false;
      fs.writeFile(file, JSON.stringify(items), { mode: 0o600 }, () => fs.chmod(file, 0o600, () => {}));
    }, 500);
  };
  // servis dayananda gözləyən yazı dərhal diskə
  const flush = () => { clearTimeout(timer); if (pending) { pending = false; fs.writeFileSync(file, JSON.stringify(items), { mode: 0o600 }); } };
  const publish = (item) => { broadcast({ type: 'history', item }); save(); };

  function add(item) {
    items.push(item);
    if (items.length > MAX) items.shift();
    publish(item);
  }
  function finish(match, patch) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].status === 'running' && match(items[i])) {
        Object.assign(items[i], patch);
        publish(items[i]);
        return;
      }
    }
  }

  function update(id, patch, onlyIf = () => true) {
    const item = items.findLast((i) => i.id === id);
    if (!item || !onlyIf(item)) return false;
    Object.assign(item, patch);
    publish(item);
    return true;
  }

  const isAgentTool = (ev) => ev.tool === 'Agent' || ev.tool === 'Task';
  // sessiya → son SendMessage (kimə, nə yazdı): davam etdirilən agentin tapşırığına başlıq olur
  const lastSend = new Map();

  // Sub-agent işə düşdü. Yeni işə salınıbsa (Agent aləti), onun tapşırığına agent id-si yazılır.
  // Əvvəl işləmiş agent SendMessage ilə davam etdirilibsə, Agent aləti çağırılmır: köhnə tapşırığı yenidən
  // açırıq (və ya yenisini yaradırıq) ki, agent işləyərkən siyahıda hər şey "Bitdi" görünməsin.
  function subagentStarted(ev, t) {
    if (!ev.agent_type) return;
    const own = (i) => i.project === ev.project && i.agent === ev.agent_type && i.source !== 'user';
    const fresh = items.findLast((i) => own(i) && i.status === 'running' && !i.agentId && (i.launched === false || t - i.t < 15000));
    if (fresh) {
      for (const i of items) if (i.launched === false && own(i)) i.launched = true;
      if (ev.agent_id) fresh.agentId = ev.agent_id;
      save();
      return;
    }
    if (!ev.agent_id) return;
    // agentin ilk tapşırığı: əvvəl qeyd etdiyimiz id, yoxsa Claude-un sessiya qovluğundakı meta faylı
    let first = null;
    try { first = toolUseIdOf(ev.session_id, ev.agent_id); } catch {}
    const known = items.findLast((i) => i.agentId === ev.agent_id) ?? (first ? items.findLast((i) => i.id === first) : null);
    if (known) known.agentId = ev.agent_id;
    if (known?.status === 'running') return;
    const send = lastSend.get(ev.session_id);
    const text = send && t - send.t < 30000 ? send.message : '';
    lastSend.delete(ev.session_id);
    if (known) {
      // session: davam etdirən söhbət (agentin transkripti indi orada yazılır)
      update(known.id, { status: 'running', end: undefined, result: undefined, resumed: t, session: ev.session_id ?? known.session });
      return;
    }
    add({
      id: first ?? crypto.randomUUID(), project: ev.project, agent: ev.agent_type, source: ev.owner ?? 'main',
      title: text ? `Davam: ${text}` : 'Əvvəlki işin davamı', prompt: text || undefined,
      status: 'running', t, session: ev.session_id, agentId: ev.agent_id, resumed: t,
    });
  }

  function observe(ev) {
    const t = ev.t ?? Date.now();
    switch (ev.hook) {
      case 'UserPromptSubmit': {
        if (!ev.prompt) return;
        // arxa planda işləyən sub-agent bitdi: bu sizin yeni tapşırığınız deyil, onun bitmə xəbəridir
        const note = taskNotification(ev.prompt);
        if (note) {
          // eyni agent davam etdirilə bilər (SendMessage), xəbər bir neçə dəfə gəlir: son vəziyyət yazılır
          const patch = { status: note.ok ? 'done' : 'error', end: t, ...(!note.ok && note.summary ? { result: note.summary } : {}) };
          if (note.toolUseId && update(note.toolUseId, patch)) return;
          // davam etdirilən agentin xəbərində tool-use-id başqa ola bilər: agent id-si (<task-id>) ilə tapırıq
          if (note.taskId) finish((i) => i.agentId === note.taskId, patch);
          return;
        }
        if (/^\s*<agent-message\b/.test(ev.prompt)) return;
        // sub-agentə paneldən yazdığınız mesaj ötürənin sessiyasından keçir: ötürənin tapşırığı deyil
        if (/^\s*\[(Office relay\b|The user writes to \S+ from the office panel)/.test(ev.prompt)) return;
        add({ id: crypto.randomUUID(), project: ev.project, agent: ev.agent_type ?? 'main', source: 'user', title: ev.prompt, status: 'running', session: ev.session_id, t });
        break;
      }
      case 'Stop':
        // bu söhbətin göndərdiyi, amma heç başlamayan sub-agent (məs. işə salınma icazə yoxlamasında bloklanıb):
        // Claude bunun üçün PostToolUse/Failure göndərmir, tapşırıq əbədi "running" qalardı
        for (const i of items.filter((x) => x.status === 'running' && x.launched === false && x.session === ev.session_id)) {
          Object.assign(i, { status: 'error', result: 'Başlamadı: işə salınma bloklandı', end: t });
          publish(i);
        }
        finish((i) => i.source === 'user' && i.session === ev.session_id, { status: ev.stopped ? 'stopped' : 'done', result: ev.result, end: t });
        // dayandırılan sessiyanın işə saldığı sub-agent tapşırıqları da bitmiş sayılır
        // (spare: yalnız cavab dayandırılıb, köməkçilər işləyir — onların tapşırıqları açıq qalır)
        if (ev.stopped && !ev.spare) finish((i) => i.project === ev.project && i.source !== 'user' && i.source === (ev.agent_type ?? 'main'), { status: 'stopped', end: t });
        break;
      case 'PreToolUse':
        if (ev.tool === 'SendMessage' && ev.session_id) {
          lastSend.set(ev.session_id, { message: ev.input?.message ?? '', t });
          if (lastSend.size > 200) lastSend.delete(lastSend.keys().next().value);
          return;
        }
        if (!isAgentTool(ev) || !ev.input?.subagent_type) return;
        add({
          id: ev.tool_use_id ?? crypto.randomUUID(), project: ev.project, agent: ev.input.subagent_type,
          source: ev.agent_type ?? 'main', title: ev.input.description || ev.input.prompt || 'Tapşırıq',
          prompt: ev.input.prompt, status: 'running', t,
          // söhbəti ötürənin sessiyasındadır (agentlog.mjs onu oradan oxuyur)
          session: ev.session_id,
          launched: false, // PostToolUse/SubagentStart gələndə true olur
        });
        break;
      case 'SubagentStart':
        subagentStarted(ev, t);
        break;
      case 'SubagentStop': {
        if (!ev.agent_type) return;
        const patch = { status: 'done', result: ev.result, end: t };
        const mine = ev.agent_id && items.some((i) => i.status === 'running' && i.agentId === ev.agent_id);
        if (mine) finish((i) => i.agentId === ev.agent_id, patch);
        else finish((i) => i.project === ev.project && i.agent === ev.agent_type && i.source !== 'user', patch);
        break;
      }
      case 'PostToolUse':
        if (isAgentTool(ev) && ev.tool_use_id) update(ev.tool_use_id, { launched: true }, (i) => i.launched === false);
        // arxa plan agenti hələ işləyir: bitməsini <task-notification> və ya SubagentStop bildirir
        if (isAgentTool(ev) && ev.tool_use_id && !ev.async) finish((i) => i.id === ev.tool_use_id, { status: 'done', end: t });
        break;
      case 'PostToolUseFailure':
        if (isAgentTool(ev) && ev.tool_use_id) finish((i) => i.id === ev.tool_use_id, { status: 'error', result: ev.error, end: t });
        break;
    }
  }

  return {
    flush,
    observe,
    list: () => items.slice(-400),
    get: (id) => items.find((i) => i.id === id),
    update,
  };
}
