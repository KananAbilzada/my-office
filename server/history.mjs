// Each agent's task history: who gave it, what was given, how it ended.
// Built from the hook events of the office's own chats: tasks you gave from the panel and tasks the Boss handed on.
//
//   source: "user"  — you gave the task (terminal or panel)
//           "main"  — the Boss handed it on
//           "<agent>" — another agent handed it on
import fs from 'node:fs';
import crypto from 'node:crypto';
import { toolUseIdOf } from './agentlog.mjs';

const MAX = 1000;

/** The notice Claude Code sends to the session when a background sub-agent finishes: <task-notification>…<tool-use-id>…<status>… */
export function taskNotification(prompt) {
  if (!/^\s*<task-notification\b/.test(prompt ?? '')) return null;
  const toolUseId = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(prompt)?.[1]?.trim() ?? null;
  const status = /<status>([^<]+)<\/status>/.exec(prompt)?.[1]?.trim() ?? 'completed';
  // short summary of the finish notice (when it ended with an error, the reason: limit, API error...)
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
  // when the service stops, write any pending save to disk at once
  const flush = () => { clearTimeout(timer); if (pending) { pending = false; fs.writeFileSync(file, JSON.stringify(items), { mode: 0o600 }); } };
  const publish = (item) => { broadcast({ type: 'history', item }); save(); };

  // a handed-on task that has just finished is unread until the user looks at it (blue dot). Tasks given by the user are not
  // marked here: their chat is (tasks.mjs → unread). A worker's own helper (source = agent) reports to its worker, not to the user
  function settle(item, patch) {
    if (patch.status === 'running') item.unread = undefined;
    else if (item.status === 'running' && (patch.status === 'done' || patch.status === 'error') && item.source !== 'user' && item.source !== item.agent) item.unread = true;
    Object.assign(item, patch);
    publish(item);
  }

  function add(item) {
    items.push(item);
    if (items.length > MAX) items.shift();
    publish(item);
  }
  function finish(match, patch) {
    for (let i = items.length - 1; i >= 0; i--) {
      if (items[i].status === 'running' && match(items[i])) {
        settle(items[i], patch);
        return;
      }
    }
  }

  function update(id, patch, onlyIf = () => true) {
    const item = items.findLast((i) => i.id === id);
    if (!item || !onlyIf(item)) return false;
    settle(item, patch);
    return true;
  }

  const isAgentTool = (ev) => ev.tool === 'Agent' || ev.tool === 'Task';
  // session → last SendMessage (to whom, what it wrote): becomes the title of the resumed agent's task
  const lastSend = new Map();

  // A sub-agent started. If it was newly launched (Agent tool), the agent id is written to its task.
  // If an agent that ran before was resumed with SendMessage, the Agent tool is not called: we reopen
  // the old task (or create a new one) so the list doesn't show everything as "Done" while the agent works.
  function subagentStarted(ev, t) {
    if (!ev.agent_type) return;
    const own = (i) => i.project === ev.project && i.agent === ev.agent_type && i.source !== 'user';
    // several helpers of one kind can start together: Claude's own note says which launch this one is
    let launch = null;
    try { if (ev.agent_id) launch = toolUseIdOf(ev.session_id, ev.agent_id); } catch {}
    const waiting = items.filter((i) => own(i) && i.status === 'running' && !i.agentId && (i.launched === false || t - i.t < 15000));
    const fresh = launch ? waiting.find((i) => i.id === launch) : waiting.at(-1);
    // no note yet and more than one candidate: PostToolUse brings the exact id
    const sure = !!launch || waiting.length === 1;
    if (fresh) {
      for (const i of items) if (i.launched === false && own(i)) i.launched = true;
      if (ev.agent_id && sure) fresh.agentId = ev.agent_id;
      save();
      return;
    }
    if (!ev.agent_id) return;
    // the agent's first task: the id we recorded earlier, otherwise the meta file in Claude's session folder
    let first = null;
    try { first = toolUseIdOf(ev.session_id, ev.agent_id); } catch {}
    const known = items.findLast((i) => i.agentId === ev.agent_id) ?? (first ? items.findLast((i) => i.id === first) : null);
    if (known) known.agentId = ev.agent_id;
    if (known?.status === 'running') return;
    const send = lastSend.get(ev.session_id);
    const text = send && t - send.t < 30000 ? send.message : '';
    lastSend.delete(ev.session_id);
    if (known) {
      // session: the chat that resumed it (the agent's transcript is now written there)
      update(known.id, { status: 'running', end: undefined, result: undefined, resumed: t, session: ev.session_id ?? known.session });
      return;
    }
    add({
      id: first ?? crypto.randomUUID(), project: ev.project, agent: ev.agent_type, source: ev.owner ?? 'main',
      title: text ? `Continued: ${text}` : 'Continuing earlier work', prompt: text || undefined,
      status: 'running', t, session: ev.session_id, agentId: ev.agent_id, resumed: t,
    });
  }

  function observe(ev) {
    const t = ev.t ?? Date.now();
    switch (ev.hook) {
      case 'UserPromptSubmit': {
        if (!ev.prompt) return;
        // a background sub-agent finished: this is not a new task from you, it is its finish notice
        const note = taskNotification(ev.prompt);
        if (note) {
          // the same agent can be resumed (SendMessage), so the notice comes several times: the latest state is written
          const patch = { status: note.ok ? 'done' : 'error', end: t, ...(!note.ok && note.summary ? { result: note.summary } : {}) };
          if (note.toolUseId && update(note.toolUseId, patch)) return;
          // a resumed agent's notice may carry a different tool-use-id: we find it by agent id (<task-id>)
          if (note.taskId) finish((i) => i.agentId === note.taskId, patch);
          return;
        }
        if (/^\s*<agent-message\b/.test(ev.prompt)) return;
        // a message you write to a sub-agent from the panel goes through the sender's session: it is not the sender's task
        if (/^\s*\[(Office relay\b|The user writes to \S+ from the office panel)/.test(ev.prompt)) return;
        add({ id: crypto.randomUUID(), project: ev.project, agent: ev.agent_type ?? 'main', source: 'user', title: ev.prompt, status: 'running', session: ev.session_id, t });
        break;
      }
      case 'Stop':
        // a sub-agent this chat sent but that never started (e.g. blocked by the launch permission check):
        // Claude sends no PostToolUse/Failure for it, so the task would stay "running" forever
        for (const i of items.filter((x) => x.status === 'running' && x.launched === false && x.session === ev.session_id)) {
          Object.assign(i, { status: 'error', result: 'Did not start: launch was blocked', end: t });
          publish(i);
        }
        finish((i) => i.source === 'user' && i.session === ev.session_id, { status: ev.stopped ? 'stopped' : 'done', result: ev.result, end: t });
        // sub-agent tasks launched by the stopped session also count as finished
        // (spare: only the reply was stopped, the helpers keep working — their tasks stay open)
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
          source: ev.agent_type ?? 'main', title: ev.input.description || ev.input.prompt || 'Task',
          prompt: ev.input.prompt, status: 'running', t,
          // its chat lives in the sender's session (agentlog.mjs reads it from there)
          session: ev.session_id,
          launched: false, // becomes true when PostToolUse/SubagentStart arrives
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
        // an id we don't know is not one of the helpers (e.g. Claude's own agent that compacts a helper's chat):
        // it must not close somebody else's task. Only an event without an id is matched by kind.
        else if (!ev.agent_id) finish((i) => i.project === ev.project && i.agent === ev.agent_type && i.source !== 'user', patch);
        break;
      }
      case 'PostToolUse':
        if (isAgentTool(ev) && ev.tool_use_id) {
          update(ev.tool_use_id, { launched: true }, (i) => i.launched === false);
          if (ev.launched_id) update(ev.tool_use_id, { agentId: ev.launched_id }, (i) => i.agentId !== ev.launched_id);
        }
        // a background agent is still working: <task-notification> or SubagentStop reports when it finishes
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
    launchOf: (agentId) => items.findLast((i) => i.agentId === agentId)?.id ?? null,
    list: () => items.slice(-400),
    get: (id) => items.find((i) => i.id === id),
    update,
    // the user looked at this worker's handed-on tasks
    seen(project, agent) {
      for (const i of items) if (i.unread && i.project === project && i.agent === agent) { i.unread = undefined; publish(i); }
    },
  };
}
