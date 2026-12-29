// Live data source for the premium office inside the Agent Office plugin.
// It reads the plugin server's event stream (GET /events, same origin) — the same Claude Code hook
// events the free office shows — or a recorded session (?replay=file.json).
// The main session is the Manager; each sub-agent's tool calls show on its own seat (see team.ts).
import type { AdapterContext, AgentDataAdapter } from '../adapter';
import { listenToServer } from '../serverStream';
import type { AgentId, Lang, Project, Task } from '../types';
import { uid } from '../types';
import { PROFILES } from '../agents';
import type { TeamRole } from './team';
import { keyFor, LEAD, changedConfig, offBuilding } from '../../myoffice/config';

interface HookEvent {
  hook: string;
  tool?: string;
  input?: Record<string, unknown>;
  prompt?: string;
  agent_type?: string;
  tool_use_id?: string;
  error?: string;
  team?: TeamRole[];
  project?: string;
  text?: string;
  severity?: string;
  level?: string;
  name?: string;
  state?: string;
  agent?: string;
  ts?: number;
  async?: boolean;
  /** My Office: the session was stopped by hand (or failed) — Claude sends no Stop hook then, the office does */
  stopped?: boolean;
  /** My Office: only the answer was stopped, background helpers keep working */
  spare?: boolean;
  /** My Office: another chat of the same worker is still working */
  busy?: boolean;
  /** My Office: the worker whose own session this is (e.g. "lead"), so its helper sub-agents show on that worker */
  owner?: string;
  session_id?: string;
}

/** launched: false from PreToolUse until SubagentStart/PostToolUse prove the sub-agent really started;
 *  session: the chat that sent it off (a blocked launch is only noticed when that chat stops) */
type OpenTask = Task & { toolUseId?: string; startedReal: number; boss?: AgentId; launched?: boolean; session?: string };

/** Claude Code tells a session that a background sub-agent finished with a <task-notification> prompt. */
function taskNotification(prompt = '') {
  if (!/^\s*<task-notification\b/.test(prompt)) return null;
  const toolUseId = /<tool-use-id>([^<]+)<\/tool-use-id>/.exec(prompt)?.[1]?.trim();
  const status = /<status>([^<]+)<\/status>/.exec(prompt)?.[1]?.trim() ?? 'completed';
  return { toolUseId, ok: status === 'completed' };
}

const SPAWN = new Set(['Task', 'Agent']);
const short = (s: unknown, n: number) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const base = (p: unknown) => String(p ?? '').split('/').pop();
function describe(tool = '', input: Record<string, unknown> = {}) {
  if (input.file_path) return `${tool} ${base(input.file_path)}`;
  if (input.command) return `${tool} ${short(input.command, 60)}`;
  if (input.pattern) return `${tool} "${short(input.pattern, 30)}"`;
  if (input.url) return `${tool} ${short(input.url, 40)}`;
  return tool || 'action';
}

export const replayUrl = () => { try { return new URLSearchParams(location.search).get('replay'); } catch { return null; } };

// In render mode (?render=…, frames stepped by hand) a recording plays on the render clock instead of
// real timers, so every video frame shows exactly the events that happened by then.
const RENDER_MODE = (() => { try { return new URLSearchParams(location.search).has('render'); } catch { return false; } })();
const queue: { at: number; fire: () => void }[] = [];
const later: { at: number; fire: () => void }[] = [];
let renderMs = 0, recordedAt = 0;
/** The adapter's clock: real time, or in render mode the recording's own time (so a slow render changes nothing). */
const now = () => (RENDER_MODE ? recordedAt + renderMs : Date.now());
/** A timer on the adapter's clock. */
function after(ms: number, fn: () => void) {
  if (!RENDER_MODE) { setTimeout(fn, ms); return; }
  later.push({ at: renderMs + ms, fire: fn });
  later.sort((a, b) => a.at - b.at);
}
/** Called by RenderController with the render time in seconds. */
export function replayAdvance(t: number) {
  renderMs = t * 1000;
  for (;;) {
    const q = queue[0], l = later[0];
    const next = q && q.at <= renderMs && (!l || l.at > renderMs || q.at <= l.at) ? queue : l && l.at <= renderMs ? later : null;
    if (!next) break;
    next.shift()!.fire();
  }
}

export class PluginAdapter implements AgentDataAdapter {
  readonly kind = 'claude-code' as const;
  readonly label = 'Claude Code (My Office)';
  readonly isSimulated = false;
  readonly can = { submit: false, assign: false, pause: false, chat: false, speed: false };

  private ctx!: AdapterContext;
  private stop: (() => void) | null = null;
  private timers: ReturnType<typeof setTimeout>[] = [];
  private project: Project | null = null;
  /** the job each person is on now (one per seat) */
  private open = new Map<AgentId, OpenTask>();
  /** every spawned job still running, by tool_use_id: a background job ends long after its launch */
  private pending = new Map<string, OpenTask>();
  private calm = new Map<AgentId, object>();
  onStatus?: (s: 'connecting' | 'open' | 'error') => void;
  onTeam?: () => void;
  private seen = false;
  private build?: number;
  /** Is this sub-agent a person in project.json (not a helper such as web-fetch or Explore)? */
  private known(ev: HookEvent, agent?: string | null) { return !!PROFILES[keyFor(ev.project ?? '', agent)]; }
  /** The person an event belongs to. A helper sub-agent that is not in project.json shows on the worker
   *  whose session started it (ev.owner), and only in the Boss's own sessions on the Boss. */
  private who(ev: HookEvent, agent?: string | null) {
    const k = keyFor(ev.project ?? '', agent);
    if (PROFILES[k]) return k;
    const o = ev.owner ? keyFor(ev.project ?? '', ev.owner) : '';
    return o && PROFILES[o] ? o : LEAD;
  }

  connect(ctx: AdapterContext) {
    this.ctx = ctx;
    ctx.emit({ type: 'reset' });
    this.onStatus?.('connecting');
    const replay = replayUrl();
    if (replay) { this.replay(replay); return; }
    this.stop = listenToServer({
      onStatus: (s) => this.onStatus?.(s),
      onMessage: (data) => {
        // My Office server: { type: 'event', ev } carries a Claude Code hook event; a new building config reloads the page
        if (data.type === 'event') this.handle(data.ev);
        else if (data.type === 'config' && this.seen && changedConfig(data.config)) location.reload();
        else if (data.type === 'snapshot') {
          // the office restarted with a newly built page (e.g. after an update)
          if (this.build !== undefined && data.build !== this.build) return void location.reload();
          this.build = data.build;
          this.seen = true;
        }
      },
    });
  }

  private async replay(file: string) {
    try {
      const rec = await fetch(file).then((r) => r.json());
      recordedAt = Date.parse(rec.recordedAt) || Date.now();
      this.onStatus?.('open');
      // real gaps can be milliseconds; stretch them so people have time to walk
      let at = 0, prev = 0;
      for (const { t, ev } of rec.events as { t: number; ev: HookEvent }[]) {
        const gap = Math.min(Math.max(t - prev, ev.hook === 'PreToolUse' ? 900 : 300), 6000);
        prev = t; at += gap;
        if (RENDER_MODE) queue.push({ at, fire: () => this.handle(ev) });
        else this.timers.push(setTimeout(() => this.handle(ev), at));
      }
    } catch { this.onStatus?.('error'); }
  }

  disconnect() {
    this.stop?.();
    this.stop = null;
    this.timers.forEach(clearTimeout);
    this.timers = [];
  }

  submitProject() {}
  assignTask() {}
  pauseAgent() {}
  resumeAgent() {}
  async ask(id: AgentId, _text: string, lang: Lang) {
    const a = this.ctx.getState().agents[id];
    const t = a.currentTaskId ? this.ctx.getState().tasks[a.currentTaskId] : null;
    if (lang === 'uz') return t ? `Men ${a.name}. Hozir "${t.title}" ustida ishlayapman. Buyruqlar terminaldagi Claude Code’dan keladi.` : `Men ${a.name}. Hozir bo‘shman: vazifani terminaldagi Claude Code beradi.`;
    return t ? `I'm ${a.name}. I'm working on "${t.title}" right now. My orders come from Claude Code in your terminal.` : `I'm ${a.name}. I'm free right now: Claude Code in your terminal hands out the work.`;
  }

  private log(agentId: AgentId, kind: 'action' | 'task' | 'result' | 'status' | 'error', text: string) {
    this.ctx.emit({ type: 'log', entry: { id: uid('log'), ts: now(), agentId, kind, text } });
  }
  private patch(id: AgentId, patch: Record<string, unknown>) { this.ctx.emit({ type: 'agent.patch', id, patch }); }
  private say(from: AgentId, text: string, to: AgentId | 'all' | 'user' = 'all') {
    this.ctx.emit({ type: 'message', message: { id: uid('msg'), ts: now(), from, to, text, channel: 'team' } });
  }
  private settle(id: AgentId, ms: number, patch: Record<string, unknown>) {
    const token = {};
    this.calm.set(id, token);
    after(ms, () => { if (this.calm.get(id) === token) this.patch(id, patch); });
  }

  /** Close one spawned job by its tool_use_id: the seat's current job, or an older one it was given meanwhile. */
  private finishTool(toolUseId: string, ok = true) {
    const t = this.pending.get(toolUseId);
    if (!t) return false;
    const seat = t.assignee as AgentId;
    if (this.open.get(seat) === t) { this.finish(seat, ok); return true; }
    this.pending.delete(toolUseId);
    const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...task } = t;
    this.ctx.emit({ type: 'task.upsert', task: { ...task, status: ok ? 'completed' : 'error', progress: 100, completedAt: now() } });
    return true;
  }

  private finish(seat: AgentId, ok = true) {
    const t = this.open.get(seat);
    if (!t) return;
    this.open.delete(seat);
    if (t.toolUseId) this.pending.delete(t.toolUseId);
    const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...task } = t;
    this.ctx.emit({ type: 'task.upsert', task: { ...task, status: ok ? 'completed' : 'error', progress: 100, completedAt: now() } });
    // a helper sub-agent (web-fetch, Explore…) ran on its boss's own seat: the boss is still at work
    if (t.boss === seat) {
      this.patch(seat, { currentTaskId: null });
      this.log(seat, ok ? 'result' : 'error', `${ok ? 'Done' : 'Failed'}: ${t.title}`);
      return;
    }
    this.patch(seat, { status: ok ? 'completed' : 'error', currentTaskId: null, place: 'desk' });
    this.log(seat, ok ? 'result' : 'error', `${ok ? 'Done' : 'Failed'}: ${t.title}`);
    this.say(seat, ok ? `Done: ${t.title} ✅` : `I hit a problem on "${t.title}".`, LEAD);
    // after a finished job: a coffee, then back to the desk
    if (ok) this.settle(seat, 2500, { status: 'idle', place: 'coffee' });
    if (this.project && !this.open.size) {
      this.project.progress = 100;
      this.ctx.emit({ type: 'project.upsert', project: { ...this.project } });
    }
  }

  /** A chat ended while a sub-agent it sent off never started (e.g. the launch was blocked by a permission check):
   *  Claude sends no PostToolUse/failure for that, so the seat would show "working" forever. */
  private dropUnlaunched(session?: string) {
    if (!session) return;
    for (const [id, t] of [...this.pending]) {
      if (t.launched !== false || t.session !== session) continue;
      this.pending.delete(id);
      const seat = t.assignee as AgentId;
      const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...task } = t;
      this.ctx.emit({ type: 'task.upsert', task: { ...task, status: 'error', progress: 100, completedAt: now() } });
      if (this.open.get(seat) !== t) continue;
      this.open.delete(seat);
      if (seat === t.boss) { this.patch(seat, { currentTaskId: null }); continue; }
      this.calm.delete(seat);
      this.patch(seat, { status: 'idle', currentTaskId: null });
      this.log(seat, 'error', `Not started (launch blocked): ${t.title}`);
    }
  }

  /** a session was stopped: its owner and everyone it sent off go back to idle, their open jobs are dropped.
   *  spare: only the owner's answer was stopped, the helpers it sent off in the background keep working. */
  private halt(boss: AgentId, spare = false) {
    for (const [id, t] of [...this.pending]) {
      if (t.assignee !== boss && t.boss !== boss && boss !== LEAD) continue;
      if (spare && t.assignee !== boss) continue;
      this.pending.delete(id);
      if (this.open.get(t.assignee as AgentId) === t) continue; // closed with its seat below
      const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...task } = t;
      this.ctx.emit({ type: 'task.upsert', task: { ...task, status: 'paused', completedAt: now() } });
    }
    for (const [seat, t] of [...this.open]) {
      if (seat !== boss && t.boss !== boss && boss !== LEAD) continue;
      if (spare && seat !== boss) continue;
      this.open.delete(seat);
      const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...task } = t;
      this.ctx.emit({ type: 'task.upsert', task: { ...task, status: 'paused', completedAt: now() } });
      this.calm.delete(seat);
      this.patch(seat, { status: 'idle', currentTaskId: null });
    }
    this.calm.delete(boss);
    this.patch(boss, { status: 'idle', currentTaskId: null });
    this.log(boss, 'status', 'Stopped');
    if (boss === LEAD && this.project) {
      this.project.status = 'stopped';
      this.ctx.emit({ type: 'project.upsert', project: { ...this.project } });
    }
  }

  private handle(ev: HookEvent) {
    // a project with no room in the building (more projects than rooms): its work is in its panel, not in 3D
    if (ev.project && offBuilding(ev.project)) return;
    const { emit } = this.ctx;
    const tool = ev.tool ?? '';
    switch (ev.hook) {
      case 'SessionStart':
        this.patch(LEAD, { status: 'idle', place: 'desk' });
        this.log(LEAD, 'status', 'Session started');
        return;
      case 'SessionEnd':
        this.patch(LEAD, { status: 'idle' });
        this.log(LEAD, 'status', 'Session closed');
        return;
      case 'UserPromptSubmit': {
        // My Office: a session started straight on a worker (e.g. a task the Boss assigned) belongs to that worker
        const boss = this.who(ev, ev.agent_type);
        // a background sub-agent reporting back arrives as a prompt; it is not a new request
        const note = taskNotification(ev.prompt);
        if (note?.toolUseId) this.finishTool(note.toolUseId, note.ok);
        if (note || /^\s*<agent-message\b/.test(ev.prompt ?? '')) { if (note) this.log(boss, 'status', 'A sub-agent reported back'); return; }
        const title = short(ev.prompt, 90) || 'New request';
        if (boss === LEAD) {
          this.project = { id: uid('prj'), title, status: 'running', progress: 0, createdAt: now(), taskIds: [] };
          emit({ type: 'project.upsert', project: { ...this.project } });
        }
        emit({ type: 'message', message: { id: uid('msg'), ts: now(), from: 'user', to: boss, text: title, channel: 'team' } });
        this.calm.delete(boss);
        this.patch(boss, { status: 'thinking', place: 'desk' });
        this.log(boss, 'task', `Request: ${title}`);
        return;
      }
      case 'PreToolUse': {
        if (SPAWN.has(tool)) {
          const boss = this.who(ev, ev.agent_type);
          // a helper that is not a person in project.json works on its boss's own seat
          const sub = String(ev.input?.subagent_type ?? '');
          const seat = this.known(ev, sub) ? this.who(ev, sub) : boss;
          const title = short(ev.input?.description ?? ev.input?.prompt, 70) || 'Sub-agent task';
          const task: OpenTask = {
            id: uid('task'), projectId: this.project?.id ?? null, title, assignee: seat, status: 'running', progress: 10,
            dependsOn: [], effort: 0, createdAt: now(), startedAt: now(), source: 'plan', toolUseId: ev.tool_use_id, startedReal: now(), boss,
            launched: false, session: ev.session_id,
          };
          this.open.set(seat, task);
          if (ev.tool_use_id) this.pending.set(ev.tool_use_id, task);
          if (this.project) { this.project.taskIds.push(task.id); this.project.status = 'running'; emit({ type: 'project.upsert', project: { ...this.project } }); }
          const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...plain } = task;
          emit({ type: 'task.upsert', task: plain });
          this.calm.delete(seat);
          this.patch(seat, { status: 'working', currentTaskId: task.id, place: 'desk' });
          // the one sending the work is at work too: back at the desk, and a coffee planned after an earlier job is off
          this.calm.delete(boss);
          this.patch(boss, { status: 'working', place: 'desk' });
          if (seat === boss) { this.log(boss, 'task', `Helper (${sub || 'agent'}): ${title}`); return; }
          this.say(boss, `${PROFILES[seat].name}, ${title}`, seat);
          this.log(boss, 'task', `→ ${PROFILES[seat].name}: ${title}`);
          return;
        }
        const who = this.who(ev, ev.agent_type);
        const t = this.open.get(who);
        if (t) {
          t.progress = Math.min(92, t.progress + 9);
          const { toolUseId: _a, startedReal: _b, boss: _c, launched: _d, session: _e, ...plain } = t;
          emit({ type: 'task.upsert', task: plain });
        }
        this.calm.delete(who);
        this.patch(who, { status: 'working', place: 'desk' });
        this.log(who, 'action', describe(tool, ev.input));
        return;
      }
      case 'SubagentStart': {
        if (!this.known(ev, ev.agent_type)) return;
        const t = this.open.get(this.who(ev, ev.agent_type));
        if (t) t.launched = true;
        return;
      }
      case 'PostToolUse': {
        if (SPAWN.has(tool)) {
          const p = ev.tool_use_id ? this.pending.get(ev.tool_use_id) : undefined;
          if (p) p.launched = true;
          // a foreground sub-agent returns here; a background one returns at once (async) and ends with SubagentStop
          if (ev.async) return;
          const t = ev.tool_use_id ? this.pending.get(ev.tool_use_id) : undefined;
          // ev.async is missing on older events: a return within 2.5 s was a background launch
          if (t && (ev.async === false || now() - t.startedReal > 2500)) this.finishTool(ev.tool_use_id!, true);
        }
        return;
      }
      case 'PostToolUseFailure': {
        // the sub-agent could not be sent off (or failed): its seat must not stay "working"
        if (SPAWN.has(tool) && ev.tool_use_id) this.finishTool(ev.tool_use_id, false);
        const who = this.who(ev, ev.agent_type);
        const err = short(String(ev.error ?? '').split('\n').find((l) => l.trim()) ?? '', 90);
        this.patch(who, { status: 'error' });
        this.log(who, 'error', `${tool} failed${err ? `: ${err}` : ''}`);
        this.settle(who, 4000, { status: 'working', place: 'desk' });
        return;
      }
      case 'SubagentStop': {
        // the server says which launch ended: exactly that job is closed, not another one of the same kind
        const closed = !!ev.tool_use_id && this.finishTool(ev.tool_use_id, true);
        // a helper's stop says nothing about its boss, who keeps working; so does a copy of the boss themselves
        if (!this.known(ev, ev.agent_type)) return;
        const seat = this.who(ev, ev.agent_type);
        if (closed || (ev.owner && seat === this.who(ev, ev.owner))) return;
        if (this.open.has(seat)) { if (!ev.tool_use_id) this.finish(seat, true); }
        // its task was already closed: just make sure nobody is left "working"
        else if (seat !== LEAD) this.settle(seat, 800, { status: 'idle' });
        return;
      }
      case 'Stop': {
        // My Office: a worker's own session finished (not the Boss's)
        const boss = this.who(ev, ev.agent_type);
        this.dropUnlaunched(ev.session_id);
        // My Office: one of the worker's chats ended while another of their chats is still working
        if (ev.busy && boss !== LEAD) {
          this.log(boss, 'result', ev.stopped ? 'One chat stopped' : 'One chat answered');
          return;
        }
        if (ev.stopped) { this.halt(boss, !!ev.spare); return; }
        if (boss !== LEAD) {
          this.finish(boss, true);
          this.patch(boss, { status: 'completed' });
          this.log(boss, 'result', 'Answer ready');
          this.settle(boss, 3000, { status: 'idle' });
          return;
        }
        if (!this.open.size) {
          if (this.project) {
            this.project.status = 'completed'; this.project.progress = 100; this.project.completedAt = now();
            emit({ type: 'project.upsert', project: { ...this.project } });
          }
          this.patch(LEAD, { status: 'completed' });
          this.log(LEAD, 'result', 'Answer ready');
          this.settle(LEAD, 3000, { status: 'idle' });
        }
        return;
      }
      case 'Log':
      case 'Service': {
        const who = this.who(ev, ev.agent);
        const bad = /major|critical|moderate|error/.test(`${ev.severity ?? ''} ${ev.level ?? ''}`) || (ev.state && ev.state !== 'up');
        const text = ev.hook === 'Service' ? `${ev.name}: ${ev.state}` : short(ev.text, 110);
        this.log(who, bad ? 'error' : 'status', text);
        return;
      }
    }
  }
}
