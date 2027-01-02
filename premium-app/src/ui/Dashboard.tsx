import { openAsk, openHelper, pasteToLead, sendToLead } from '../myoffice/TaskBridge';
import { useAsks, type AgentAsk } from '../myoffice/asks';
import { useHelpers, type LiveHelper } from '../myoffice/helpers';
import { useUnread } from '../myoffice/unread';
import { LEAD, personOf } from '../myoffice/config';
import { useEffect, useMemo, useState } from 'react';
import { useOffice, selectProject } from '../store/useOffice';
import { AGENT_IDS } from '../core/types';
import { PROFILES } from '../core/agents';
import { AgentBadge, Btn, Progress, Section, StatusPill, clock } from './common';

export const EXAMPLES = ['Create a modern e-commerce website.', 'Build an admin dashboard with charts', 'Landing page for a coffee brand'];

// My Office: a general task goes to the Boss (the office boss), who hands it to the right person in the team.
function TaskInput() {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const lead = PROFILES[LEAD]?.name ?? 'Boss';
  const go = () => {
    const t = text.trim();
    if (!t) return;
    setError('');
    sendToLead(t).then(() => setText('')).catch((e: Error) => setError(e.message));
  };
  return (
    <Section title={`Task for ${lead}`}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } }}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (!files.length) return;
          e.preventDefault();
          pasteToLead(files, text.trim());
          setText('');
        }}
        placeholder={`General task: ${lead} picks the project and the worker, who starts at once`}
        className="w-full resize-none rounded-lg border border-line bg-black/30 px-3 py-2 text-[13px] outline-none placeholder:text-muted/70 focus:border-accent/60" />
      <div className="mt-2 flex items-center gap-2">
        <Btn variant="primary" onClick={go} disabled={!text.trim()}>▶ Send</Btn>
        {error && <span className="text-[11px] text-red-400">{error}</span>}
      </div>
    </Section>
  );
}

function Stats() {
  const agents = useOffice((s) => s.agents);
  const tasks = useOffice((s) => s.tasks);
  const project = useOffice(selectProject);
  const list = Object.values(tasks);
  const active = AGENT_IDS.filter((id) => !agents[id].vacant && ['working', 'thinking', 'error'].includes(agents[id].status)).length;
  const staffed = AGENT_IDS.filter((id) => !agents[id].vacant).length;
  const running = list.filter((t) => t.status === 'running').length;
  const completed = list.filter((t) => t.status === 'completed').length;
  const pct = Math.round(project?.progress ?? 0);
  const cards = [
    { label: 'Active Agents', value: `${active}/${staffed}`, color: '#22c55e' },
    { label: 'Running Tasks', value: running, color: '#fbbf24' },
    { label: 'Completed Tasks', value: completed, color: '#38bdf8' },
    { label: 'Project Progress', value: `${pct}%`, color: '#7c9cff' },
  ];
  return (
    <div className="grid grid-cols-2 gap-2">
      {cards.map((c) => (
        <div key={c.label} className="panel px-3 py-2.5">
          <div className="text-[10.5px] font-semibold uppercase tracking-wider text-muted">{c.label}</div>
          <div className="mt-0.5 text-[22px] font-bold tabular-nums" style={{ color: c.color }}>{c.value}</div>
        </div>
      ))}
      <div className="panel col-span-2 px-3 py-2.5">
        <div className="mb-1.5 flex items-center justify-between text-[12px]">
          <span className="truncate font-semibold">{project ? project.title : 'No project yet'}</span>
          <span className="ml-2 shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-bold uppercase text-muted">{project?.status ?? 'idle'}</span>
        </div>
        <Progress value={pct} color={project?.status === 'completed' ? '#22c55e' : '#7c9cff'} h={8} />
      </div>
    </div>
  );
}

const BUSY_RANK: Record<string, number> = { working: 0, thinking: 0, error: 1, completed: 2 };

// Agent Activity: agents are grouped by room (project); the Boss is in the office group.
// Working groups on top, and inside a group the working ones on top; click a group's header to collapse it (remembered).
const ACTIVE = ['working', 'thinking', 'error'];
const COLLAPSE_KEY = 'myoffice.activity.collapsed';
const readCollapsed = (): Record<string, boolean> => {
  try { return JSON.parse(localStorage.getItem(COLLAPSE_KEY) ?? '{}'); } catch { return {}; }
};

// Someone who waits for the user's answer stands out: amber row that pulses, and the pill says what is needed.
const ASK_ROW = 'ask-row';
function AskPill({ ask }: { ask: AgentAsk }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-demo px-2 py-0.5 text-[11px] font-bold text-slate-950">
      {ask.kind === 'question' ? '? Question' : '! Needs permission'}{ask.count > 1 ? ` (${ask.count})` : ''}
    </span>
  );
}

/** Finished something you have not opened yet (like the blue dot in Claude). It goes away once you look at the chat. */
function UnreadDot({ className = '' }: { className?: string }) {
  return <span role="img" aria-label="Finished, not opened yet" title="Finished, not opened yet" className={`h-2.5 w-2.5 shrink-0 rounded-full bg-[#3b9dff] ${className}`} />;
}
const ON_BADGE = 'absolute -right-0.5 -top-0.5 ring-2 ring-[#16171d]';

/** Helpers a worker has running right now, nested under their row. A finished helper's row goes away. */
function HelperRows({ id }: { id: string }) {
  const list = useHelpers((s) => s.byAgent[id]);
  const [, tick] = useState(0);
  const any = !!list?.length;
  useEffect(() => {
    if (!any) return;
    const timer = setInterval(() => tick((n) => n + 1), 30_000); // the minutes
    return () => clearInterval(timer);
  }, [any]);
  if (!list?.length) return null;
  const mins = (h: LiveHelper) => (h.t ? `${Math.max(0, Math.floor((Date.now() - h.t) / 60_000))}m` : '');
  return (
    <div className="mb-1 ml-5 flex flex-col gap-0.5 border-l border-white/12 pl-2" role="group" aria-label={`Helpers of ${PROFILES[id].name}`}>
      {list.map((h) => (
        <button key={h.id} onClick={() => openHelper(h)} title={`${h.title}${h.now ? `\n${h.now}` : ''}\nClick to see its chat`}
          className="flex items-start gap-2 rounded-md px-1.5 py-1 text-left transition hover:bg-white/6">
          <span className="mt-[5px] h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#22c55e] motion-reduce:animate-none" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[12px]">{h.title}</span>
            {h.now && <span className="block truncate text-[11px] text-muted">{h.now}</span>}
          </span>
          <span className="shrink-0 text-[11px] tabular-nums text-muted">{mins(h)}</span>
        </button>
      ))}
    </div>
  );
}

function AgentRow({ id }: { id: string }) {
  const ask = useAsks((s) => s.byAgent[id]);
  const a = useOffice((s) => s.agents[id]);
  const unread = useUnread((s) => !!s.byAgent[id]);
  const task = useOffice((s) => (a?.currentTaskId ? s.tasks[a.currentTaskId] : undefined));
  // a helper has its own row below: its title is not repeated here
  const nested = useHelpers((s) => !!task && !!s.byAgent[id]?.some((h) => h.title.slice(0, 60) === task.title.slice(0, 60)));
  const t = nested ? undefined : task;
  const select = useOffice((s) => s.select);
  const selected = useOffice((s) => s.selectedId);
  return (
    <button onClick={() => (ask ? openAsk(ask.id) : select(id))} title={ask ? 'Click to answer' : undefined}
      className={`flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition hover:bg-white/6 ${ask ? ASK_ROW : selected === id ? 'bg-white/8' : ''}`}>
      <span className="relative shrink-0"><AgentBadge id={id} />{unread && <UnreadDot className={ON_BADGE} />}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[13px] font-semibold">{a.name} <span className="font-normal text-muted">· {PROFILES[id].role.replace(' Agent', '')}</span></span>
          {ask ? <AskPill ask={ask} /> : <StatusPill status={a.status} />}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <span className={`truncate text-[11px] ${ask ? 'text-demo' : 'text-muted'}`}>{ask ? ask.what : t ? t.title : a.place === 'meeting' ? 'In the meeting room' : a.place === 'coffee' ? 'Coffee break' : a.place === 'security' ? 'In Cyber Security' : '—'}</span>
        </div>
        {t && <div className="mt-1"><Progress value={t.progress} color={a.color} h={4} /></div>}
      </div>
    </button>
  );
}

function AgentActivity() {
  const agents = useOffice((s) => s.agents);
  const asks = useAsks((s) => s.byAgent);
  const unread = useUnread((s) => s.byAgent);
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggle = (k: string) => setCollapsed((c) => {
    const n = { ...c, [k]: !c[k] };
    try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(n)); } catch { /* no storage: just for this session */ }
    return n;
  });
  const groups = useMemo(() => {
    const byKey = new Map<string, { key: string; name: string; ids: string[]; order: number }>();
    AGENT_IDS.forEach((id, i) => {
      if (agents[id].vacant) return;
      const p = personOf(id);
      const key = id === LEAD || !p ? '__office' : p.project;
      const name = key === '__office' ? 'Office' : p!.roomName || p!.project;
      const g = byKey.get(key) ?? { key, name, ids: [], order: key === '__office' ? -1 : i };
      g.ids.push(id);
      byKey.set(key, g);
    });
    return [...byKey.values()].map((g) => {
      // whoever waits for an answer first, then the working ones: working/thinking/error → just finished → the rest (in their own order)
      const ids = g.ids.map((id, i) => ({ id, i, rank: asks[id] ? -1 : BUSY_RANK[agents[id].status] ?? 9 }))
        .sort((x, y) => x.rank - y.rank || x.i - y.i).map((x) => x.id);
      const active = ids.filter((id) => ACTIVE.includes(agents[id].status)).length;
      const waiting = ids.filter((id) => asks[id]).length;
      return { ...g, ids, active, waiting };
    }).sort((x, y) => (x.key === '__office' ? -1 : y.key === '__office' ? 1 : 0) || (y.waiting > 0 ? 1 : 0) - (x.waiting > 0 ? 1 : 0) || (y.active > 0 ? 1 : 0) - (x.active > 0 ? 1 : 0) || x.order - y.order);
  }, [agents, asks]);
  return (
    <Section title="Agent Activity">
      <div className="flex flex-col gap-2">
        {groups.map((g) => {
          const shut = !!collapsed[g.key];
          return (
            <div key={g.key} className="flex flex-col gap-1">
              <button onClick={() => toggle(g.key)} title={shut ? 'Expand group' : 'Collapse group'}
                className="flex items-center gap-1.5 rounded px-1 py-0.5 text-left text-[10.5px] font-semibold uppercase tracking-wider text-muted hover:bg-white/5">
                <span className={`inline-block w-2.5 transition-transform ${shut ? '' : 'rotate-90'}`}>▸</span>
                <span className="truncate">{g.name}</span>
                {shut && g.ids.some((id) => unread[id]) && <UnreadDot />}
                {g.waiting > 0 && <span className="ml-auto shrink-0 rounded bg-demo px-1.5 py-0.5 font-bold normal-case tracking-normal text-slate-950">! {g.waiting} waiting</span>}
                <span className={`${g.waiting ? '' : 'ml-auto'} shrink-0 rounded px-1.5 py-0.5 font-bold tabular-nums normal-case tracking-normal`}
                  style={{ color: g.active ? '#22c55e' : undefined, background: g.active ? 'rgba(34,197,94,0.12)' : 'rgba(255,255,255,0.05)' }}>
                  {g.active ? `${g.active}/${g.ids.length} working` : g.ids.length}
                </span>
              </button>
              {!shut && (
                <div className="flex flex-col gap-1 border-l border-white/8 pl-1.5">
                  {g.ids.map((id) => <div key={id} className="flex flex-col"><AgentRow id={id} /><HelperRows id={id} /></div>)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Section>
  );
}

function Timeline() {
  const tasks = useOffice((s) => s.tasks);
  const project = useOffice(selectProject);
  const select = useOffice((s) => s.select);
  const list = useMemo(() => (project ? project.taskIds.map((i) => tasks[i]).filter(Boolean) : Object.values(tasks)), [project, tasks]);
  if (!list.length) return <Section title="Task Timeline"><p className="text-[12px] text-muted">Tasks appear here once the manager splits the project.</p></Section>;
  const start = Math.min(...list.map((t) => t.startedAt ?? t.createdAt));
  const end = Math.max(Date.now(), ...list.map((t) => t.completedAt ?? Date.now()));
  const span = Math.max(1, end - start);
  return (
    <Section title="Task Timeline" right={<span className="text-[11px] text-muted">{list.filter((t) => t.status === 'completed').length}/{list.length} done</span>}>
      <div className="scroll-thin flex max-h-56 flex-col gap-1 overflow-y-auto pr-1">
        {list.map((t) => {
          const s0 = t.startedAt ? ((t.startedAt - start) / span) * 100 : 0;
          const s1 = t.startedAt ? (((t.completedAt ?? Date.now()) - start) / span) * 100 : 0;
          const color = PROFILES[t.assignee].color;
          return (
            <button key={t.id} onClick={() => select(t.assignee, 'tasks')} className="group grid grid-cols-[1fr_92px] items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-white/5">
              <span className="truncate text-[11.5px]">
                <span className="mr-1 inline-block h-2 w-2 rounded-full align-middle" style={{ background: color }} />
                <span className={t.status === 'completed' ? 'text-muted line-through decoration-white/20' : ''}>{t.title}</span>
              </span>
              <span className="relative h-2.5 rounded-full bg-white/6">
                {t.startedAt && (
                  <span className="absolute top-0 h-full rounded-full" style={{ left: `${s0}%`, width: `${Math.max(3, s1 - s0)}%`, background: t.status === 'completed' ? color : `${color}aa`, outline: t.status === 'running' ? `1px solid ${color}` : undefined }} />
                )}
              </span>
            </button>
          );
        })}
      </div>
    </Section>
  );
}

function RecentLog() {
  const logs = useOffice((s) => s.logs);
  const recent = logs.filter((l) => l.kind !== 'status').slice(-7).reverse();
  return (
    <Section title="Recent activity">
      <div className="flex flex-col gap-1">
        {recent.length === 0 && <p className="text-[12px] text-muted">Nothing yet.</p>}
        {recent.map((l) => (
          <div key={l.id} className="flex items-baseline gap-2 text-[11.5px]">
            <span className="shrink-0 font-mono text-[10.5px] text-muted">{clock(l.ts)}</span>
            <span className="shrink-0 font-semibold" style={{ color: PROFILES[l.agentId].color }}>{PROFILES[l.agentId].name}</span>
            <span className={`truncate ${l.kind === 'error' ? 'text-red-300' : l.kind === 'result' ? 'text-emerald-300' : 'text-ink/85'}`}>{l.text}</span>
          </div>
        ))}
      </div>
    </Section>
  );
}

export function Dashboard() {
  return (
    <div className="scroll-thin pointer-events-auto flex h-full w-[340px] flex-col gap-2 overflow-y-auto pb-3 pr-1">
      <Stats />
      <TaskInput />
      <AgentActivity />
      <Timeline />
      <RecentLog />
    </div>
  );
}
