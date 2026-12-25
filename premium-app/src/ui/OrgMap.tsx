// Office map: who is who, who reports to whom, each one's rules and access, who is working now.
// The data comes from the server (POST /api/org → server/org.mjs) and is rebuilt from the files every time.
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { AnimatePresence, motion } from 'motion/react';
import { renderMarkdown } from '@office-web/markdown.js';
import { openTasks } from '../myoffice/TaskBridge';
import { LEAD } from '../myoffice/config';

type Access = { label: string; detail: string; ok: boolean };
type Section = { title: string; body: string };
type Live = { convs?: number; working?: boolean; helpers?: number; current?: string | null; lastActive?: number | null; model?: string | null };
type OrgNode = {
  id: string; kind: 'owner' | 'boss' | 'assistant' | 'project' | 'lead' | 'worker';
  name: string; role: string; color: string; summary?: string; project?: string; agent?: string;
  model?: string; effort?: string | null; rulesFile?: string; dir?: string; path?: string; disconnected?: boolean;
  rules: Section[]; limits: string[]; access: Access[]; live?: Live;
  edit?: { description?: string; model?: string; effort?: string; limits?: string[]; sections?: { title: string | null; body: string }[]; id?: string; routing?: string[]; rulesOf?: string; modelAgent?: string; limitFallback?: string; limitFallbackEffort?: string };
};
type OrgEdge = { from: string; to: string; kind: EdgeKind; label: string };
type EdgeKind = 'command' | 'assign' | 'member' | 'leads' | 'ask';
type OfficeSettings = { name: string; ownerName: string; bossName: string; design: string; model: string; limitResume: boolean };
type Org = { office: string; generated: number; defaults: { model: string; effort: string | null; chrome: boolean }; nodes: OrgNode[]; edges: OrgEdge[]; settings: OfficeSettings; templates: string[]; designs: string[] };

export const useOrgMap = create<{ open: boolean; setOpen: (v: boolean) => void }>((set) => ({
  open: typeof location !== 'undefined' && location.hash === '#org',
  setOpen: (open) => {
    set({ open });
    // #org opens it directly (bookmark); closing clears the hash
    if (open && location.hash !== '#org') history.replaceState(null, '', '#org');
    if (!open && location.hash === '#org') history.replaceState(null, '', location.pathname + location.search);
  },
}));

const EDGE_STYLE: Record<EdgeKind, { color: string; dash?: string; name: string }> = {
  command: { color: '#f5b544', name: 'Gives tasks' },
  assign: { color: '#7c9cff', name: 'assign_task (Boss → project)' },
  leads: { color: '#3ecf8e', name: 'Lead hands out work' },
  member: { color: '#5b6478', name: 'Team member' },
  ask: { color: '#b48cff', dash: '3 4', name: 'ask_teammate (can ask)' },
};
const KIND_LABEL: Record<OrgNode['kind'], string> = {
  owner: 'Owner', boss: 'Boss', assistant: 'Manager', project: 'Project', lead: 'Team lead', worker: 'Worker',
};

// ---------- layout ----------
const W = 176, H = 66, GAP_X = 26, ROW = 128, PAD = 40;
type Pos = { x: number; y: number };

function layout(org: Org) {
  const by = new Map(org.nodes.map((n) => [n.id, n]));
  const projects = org.nodes.filter((n) => n.kind === 'project');
  const pos = new Map<string, Pos>();
  // one column per project: the lead on top, the rest below
  const cols = projects.map((p) => {
    const members = org.nodes.filter((n) => n.project === p.id);
    const lead = members.find((n) => n.kind === 'lead');
    const rest = members.filter((n) => n !== lead);
    const rows: OrgNode[][] = lead ? [[lead], rest] : [rest];
    const slots = Math.max(1, ...rows.map((r) => r.length));
    return { p, rows: rows.filter((r) => r.length), slots };
  });
  const slotW = W + GAP_X;
  const total = cols.reduce((a, c) => a + c.slots, 0) * slotW + (cols.length - 1) * 30;
  const width = Math.max(total, 3 * slotW + 220) + PAD * 2;
  let x0 = (width - total) / 2;
  const yP = PAD + ROW * 2;
  for (const c of cols) {
    const colW = c.slots * slotW;
    const cx = x0 + colW / 2;
    pos.set(c.p.id, { x: cx, y: yP });
    c.rows.forEach((r, i) => {
      const rw = r.length * slotW;
      r.forEach((n, j) => pos.set(n.id, { x: cx - rw / 2 + slotW * j + slotW / 2, y: yP + ROW * (i + 1) }));
    });
    x0 += colW + 30;
  }
  const mid = width / 2;
  pos.set('user', { x: mid, y: PAD + H / 2 });
  pos.set('rehber', { x: mid, y: PAD + ROW });
  const maxY = Math.max(...[...pos.values()].map((p) => p.y));
  return { pos, width, height: maxY + H / 2 + PAD + 30, by };
}

function edgePath(a: Pos, b: Pos, kind: EdgeKind) {
  if (kind === 'ask') {
    // same row: an arc below; different rows: from the side
    const y1 = a.y + H / 2, y2 = b.y + H / 2;
    const dip = Math.max(y1, y2) + 24 + Math.abs(a.x - b.x) * 0.12;
    return `M${a.x},${y1} C${a.x},${dip} ${b.x},${dip} ${b.x},${y2}`;
  }
  if (Math.abs(a.y - b.y) < 4) {
    const [l, r] = a.x < b.x ? [a, b] : [b, a];
    return `M${l.x + W / 2},${l.y} L${r.x - W / 2},${r.y}`;
  }
  const y1 = a.y + H / 2, y2 = b.y - H / 2, my = (y1 + y2) / 2;
  return `M${a.x},${y1} C${a.x},${my} ${b.x},${my} ${b.x},${y2}`;
}

const ago = (t?: number | null) => {
  if (!t) return 'never';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};

async function post<T = { ok: boolean }>(url: string, body: unknown = {}): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-office-ui': '1' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `HTTP ${r.status}`);
  return data as T;
}
let fresh = false; // first read after an edit: the server re-reads the projects at once
const fetchOrg = () => { const f = fresh; fresh = false; return post<Org>('/api/org', f ? { fresh: 1 } : {}); };

// ---------- component ----------
/** Zoom and pan of the graph: the mouse wheel (or a trackpad pinch) zooms at the pointer, a drag moves it.
 *  Until the user does either, the whole graph is kept fitted to the space there is. */
const MIN_ZOOM = 0.25, MAX_ZOOM = 4;
type View = { x: number; y: number; k: number };
function usePanZoom(open: boolean, size: { width: number; height: number } | null) {
  const [el, ref] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [own, setOwn] = useState<View | null>(null); // null: fitted
  const [dragging, setDragging] = useState(false);
  const fitK = size && box.w ? Math.min(1.3, box.w / size.width, box.h / size.height) : 1;
  const view: View = own ?? { k: fitK, x: size ? (box.w - size.width * fitK) / 2 : 0, y: size ? Math.max(0, Math.min(24, (box.h - size.height * fitK) / 2)) : 0 };
  const now = useRef(view);
  now.current = view;
  const zoomAt = useRef((_f: number, _px: number, _py: number) => {});
  zoomAt.current = (f, px, py) => {
    const v = now.current, k = Math.min(MAX_ZOOM, Math.max(Math.min(MIN_ZOOM, fitK), v.k * f));
    const next = { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
    now.current = next; // several wheel events can come before the next render
    setOwn(next);
  };
  useEffect(() => { if (!open) setOwn(null); }, [open]);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    // not a React handler: those are passive, and the page would scroll or zoom as well
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const d = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1);
      zoomAt.current(Math.exp(-Math.max(-120, Math.min(120, d)) * (e.ctrlKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top);
    };
    let from: { px: number; py: number; v: View; moved: boolean } | null = null;
    let swallow = false;
    const down = (e: PointerEvent) => { swallow = false; if (e.button === 0) from = { px: e.clientX, py: e.clientY, v: now.current, moved: false }; };
    const move = (e: PointerEvent) => {
      if (!from) return;
      const dx = e.clientX - from.px, dy = e.clientY - from.py;
      if (!from.moved && Math.hypot(dx, dy) < 5) return;
      if (!from.moved) { from.moved = true; setDragging(true); }
      setOwn({ ...from.v, x: from.v.x + dx, y: from.v.y + dy });
    };
    const up = () => { swallow = !!from?.moved; from = null; setDragging(false); };
    // the click that ends a drag selects nothing
    const click = (e: MouseEvent) => { if (swallow) { e.stopPropagation(); swallow = false; } };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('pointerdown', down);
    el.addEventListener('click', click, true);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('click', click, true);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [el]);
  return { ref, view, dragging, fit: () => setOwn(null), zoom: (f: number) => zoomAt.current(f, box.w / 2, box.h / 2) };
}

export function OrgMap() {
  const { open, setOpen } = useOrgMap();
  const [org, setOrg] = useState<Org | null>(null);
  const [err, setErr] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [showAsk, setShowAsk] = useState(false);
  const reloadRef = useRef<() => void>(() => {});
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const load = () => fetchOrg().then((o) => { if (alive) { setOrg(o); setErr(''); } }).catch((e) => alive && setErr(String(e.message ?? e)));
    reloadRef.current = load;
    load();
    const t = setInterval(load, 4000); // live state (who is working)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') (sel ? setSel(null) : setOpen(false)); };
    window.addEventListener('keydown', onKey);
    return () => { alive = false; clearInterval(t); window.removeEventListener('keydown', onKey); };
  }, [open, sel, setOpen]);

  useEffect(() => {
    const onHash = () => setOpen(location.hash === '#org');
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [setOpen]);
  // closed: the next opening starts clean (a selected node used to keep the New project form hidden)
  useEffect(() => { if (!open) { setSel(null); setAdding(false); } }, [open]);

  const L = useMemo(() => (org ? layout(org) : null), [org]);
  const pz = usePanZoom(open, L);
  const focus = hover ?? sel;
  const linked = useMemo(() => {
    const s = new Set<string>();
    if (!org || !focus) return s;
    s.add(focus);
    for (const e of org.edges) {
      if (e.kind === 'ask' && !showAsk) continue;
      if (e.from === focus) s.add(e.to);
      if (e.to === focus) s.add(e.from);
    }
    return s;
  }, [org, focus, showAsk]);

  const edges = useMemo(() => {
    if (!org) return [];
    const ledBy = new Set(org.edges.filter((e) => e.kind === 'leads').map((e) => e.to));
    return org.edges.filter((e) => (e.kind === 'ask' ? showAsk : !(e.kind === 'member' && ledBy.has(e.to))));
  }, [org, showAsk]);

  const node = org?.nodes.find((n) => n.id === sel) ?? null;
  const working = org?.nodes.filter((n) => (n.kind === 'worker' || n.kind === 'lead' || n.kind === 'boss' || n.kind === 'assistant') && n.live?.working) ?? [];

  return (
    <AnimatePresence>
      {open && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
          className="pointer-events-auto fixed inset-0 z-[61] flex flex-col bg-[#07090f]/92 backdrop-blur-md">
          {/* header */}
          <div className="flex items-center gap-3 border-b border-line px-5 py-3">
            <div className="text-[16px] font-semibold">🕸 Office map</div>
            <div className="text-[12px] text-muted">{org?.office} · who reports to whom, rules, access · built live from the files</div>
            <div className="ml-auto flex items-center gap-2 text-[12px]">
              <span className={`rounded-full px-2.5 py-1 ${working.length ? 'bg-emerald-500/15 text-emerald-300' : 'bg-white/6 text-muted'}`}>
                {working.length ? `● Working: ${working.map((n) => n.name).join(', ')}` : 'Everyone is idle'}
              </span>
              <label className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-white/6 px-2.5 py-1 hover:bg-white/10">
                <input type="checkbox" checked={showAsk} onChange={(e) => setShowAsk(e.target.checked)} /> ask_teammate lines
              </label>
              <button onClick={() => { setSel(null); setAdding(true); }} className="rounded-lg bg-white/8 px-3 py-1 font-semibold hover:bg-white/14" title="Create a new project (room)">＋ Project</button>
              <button onClick={() => setOpen(false)} className="rounded-lg bg-white/8 px-3 py-1 font-semibold hover:bg-white/14" title="Esc">✕ Close</button>
            </div>
          </div>

          <div className="flex min-h-0 flex-1">
            {/* graph */}
            <div ref={pz.ref} onClick={() => setSel(null)} onDoubleClick={(e) => { if (e.target === e.currentTarget || (e.target as Element).tagName === 'svg') pz.fit(); }}
              className={`relative min-w-0 flex-1 touch-none select-none overflow-hidden ${pz.dragging ? 'cursor-grabbing' : 'cursor-grab'}`}>
              {err && <div className="m-6 text-[13px] text-rose-300">Map failed to load: {err}</div>}
              {!org && !err && <div className="m-6 text-[13px] text-muted">Loading…</div>}
              {org && L && (
                <svg className="block h-full w-full">
                  <defs>
                    {Object.entries(EDGE_STYLE).map(([k, s]) => (
                      <marker key={k} id={`arr-${k}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                        <path d="M0,0 L10,5 L0,10 z" fill={s.color} />
                      </marker>
                    ))}
                  </defs>
                  <g transform={`translate(${pz.view.x},${pz.view.y}) scale(${pz.view.k})`}>
                  {edges.map((e, i) => {
                    const a = L.pos.get(e.from), b = L.pos.get(e.to);
                    if (!a || !b) return null;
                    const st = EDGE_STYLE[e.kind];
                    const on = !focus || (linked.has(e.from) && linked.has(e.to) && (e.from === focus || e.to === focus));
                    const d = edgePath(a, b, e.kind);
                    return (
                      <g key={i} opacity={on ? 1 : 0.12}>
                        <path d={d} fill="none" stroke={st.color} strokeWidth={on && focus ? 2.4 : 1.6} strokeDasharray={st.dash}
                          markerEnd={e.kind === 'member' ? undefined : `url(#arr-${e.kind})`} />
                        {e.label && e.kind !== 'ask' && e.kind !== 'leads' && (
                          <text x={(a.x + b.x) / 2 + (a.y === b.y ? 0 : 6)} y={a.y === b.y ? a.y - 10 : (a.y + H / 2 + b.y - H / 2) / 2}
                            fontSize="11" fill={st.color} textAnchor={a.y === b.y ? 'middle' : 'start'}>{e.label}</text>
                        )}
                      </g>
                    );
                  })}
                  {org.nodes.map((n) => {
                    const p = L.pos.get(n.id);
                    if (!p) return null;
                    const dim = focus && !linked.has(n.id);
                    const isSel = sel === n.id;
                    const isProject = n.kind === 'project';
                    return (
                      <g key={n.id} transform={`translate(${p.x - W / 2},${p.y - H / 2})`} opacity={dim ? 0.3 : 1}
                        className="cursor-pointer" onMouseEnter={() => setHover(n.id)} onMouseLeave={() => setHover(null)}
                        onClick={(ev) => { ev.stopPropagation(); setAdding(false); setSel(n.id); }}>
                        <rect width={W} height={H} rx={isProject ? 10 : 14}
                          fill={isProject ? (n.disconnected ? '#151821' : '#121a2e') : '#121520'}
                          stroke={isSel ? '#ffffff' : n.live?.working ? '#3ecf8e' : isProject ? '#2c3b63' : '#262b38'}
                          strokeWidth={isSel ? 2 : 1.3} strokeDasharray={n.disconnected ? '5 4' : undefined} />
                        {!isProject && (
                          <>
                            <circle cx={30} cy={H / 2} r={17} fill={n.color} />
                            <text x={30} y={H / 2 + 5} textAnchor="middle" fontSize="14" fontWeight="700" fill="#fff">{n.name.replace(/^Mr\.\s*/, '').slice(0, 1)}</text>
                          </>
                        )}
                        {isProject && <text x={14} y={H / 2 + 6} fontSize="18">{n.disconnected ? '⛔' : '🏢'}</text>}
                        <text x={56} y={26} fontSize="13.5" fontWeight="600" fill="#e9edf5">{n.name}</text>
                        <text x={56} y={44} fontSize="10.5" fill="#8b93a7">{(n.kind === 'lead' ? '★ ' : '') + (n.role.length > 19 ? n.role.slice(0, 18) + '…' : n.role)}</text>
                        <text x={56} y={58} fontSize="9.5" fill="#5f6779">{KIND_LABEL[n.kind]}</text>
                        {n.live?.working && (
                          <circle cx={W - 14} cy={14} r={5} fill="#3ecf8e">
                            <animate attributeName="opacity" values="1;0.3;1" dur="1.4s" repeatCount="indefinite" />
                          </circle>
                        )}
                      </g>
                    );
                  })}
                  </g>
                </svg>
              )}
              {org && L && (
                <div className="absolute bottom-4 right-4 flex items-center gap-1 rounded-lg border border-line bg-[#0b0e16]/90 p-1 text-[13px]" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} title="Mouse wheel: zoom · drag: move">
                  <button onClick={() => pz.zoom(1 / 1.3)} aria-label="Zoom out" className="h-7 w-7 rounded-md font-semibold hover:bg-white/14">−</button>
                  <span className="w-11 text-center text-[11.5px] tabular-nums text-muted">{Math.round(pz.view.k * 100)}%</span>
                  <button onClick={() => pz.zoom(1.3)} aria-label="Zoom in" className="h-7 w-7 rounded-md font-semibold hover:bg-white/14">＋</button>
                  <button onClick={pz.fit} className="h-7 rounded-md px-2 text-[12px] font-semibold hover:bg-white/14">Fit</button>
                </div>
              )}
              {/* legend */}
              <div className="pointer-events-none absolute bottom-3 left-4 flex flex-wrap gap-x-4 gap-y-1 rounded-lg bg-black/40 px-3 py-2 text-[11px] text-muted">
                {Object.entries(EDGE_STYLE).filter(([k]) => k !== 'ask' || showAsk).map(([k, s]) => (
                  <span key={k} className="flex items-center gap-1.5">
                    <svg width="22" height="6"><line x1="0" y1="3" x2="22" y2="3" stroke={s.color} strokeWidth="2" strokeDasharray={s.dash} /></svg>{s.name}
                  </span>
                ))}
                <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-emerald-400" /> working now</span>
              </div>
            </div>

            {/* detail panel */}
            <AnimatePresence>
              {adding && !node && <AddProject key="add-project" onDone={(id) => { setAdding(false); fresh = true; reloadRef.current(); if (id) setTimeout(() => setSel(`p:${id}`), 300); }} />}
              {node && org && <Detail key={node.id} node={node} org={org} reload={() => reloadRef.current()} onPick={setSel} onClose={() => setSel(null)} onChat={() => {
                setOpen(false);
                if (node.id === 'rehber') openTasks(LEAD);
                else if (node.agent && node.project) openTasks(`${node.project.slice(2)}:${node.agent}`);
              }} />}
            </AnimatePresence>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

function Detail({ node, org, reload, onPick, onClose, onChat }: { node: OrgNode; org: Org; reload: () => void; onPick: (id: string) => void; onClose: () => void; onChat: () => void }) {
  const [tab, setTab] = useState<'access' | 'rules'>('access');
  const [editing, setEditing] = useState(false);
  const editable = node.kind === 'worker' || node.kind === 'lead' || (node.kind === 'project' && !node.disconnected) || node.kind === 'owner' || !!node.edit?.rulesOf;
  const done = (removed = false) => { setEditing(false); fresh = true; reload(); if (removed) onClose(); };
  const name = (id: string) => org.nodes.find((n) => n.id === id)?.name ?? id;
  const ins = org.edges.filter((e) => e.to === node.id && e.kind !== 'ask' && e.kind !== 'member');
  const outs = org.edges.filter((e) => e.from === node.id && e.kind !== 'ask' && e.kind !== 'member');
  const asks = org.edges.filter((e) => e.from === node.id && e.kind === 'ask');
  const members = org.nodes.filter((n) => n.project === node.id);
  const parent = org.edges.find((e) => e.to === node.id && (e.kind === 'leads' || e.kind === 'member' || e.kind === 'assign' || e.kind === 'command'));
  const canChat = node.kind === 'boss' || node.kind === 'assistant' || node.kind === 'worker' || node.kind === 'lead';
  const live = node.live;

  return (
    <motion.aside initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} exit={{ x: 40, opacity: 0 }}
      className="flex w-[440px] shrink-0 flex-col border-l border-line bg-[#0b0e16]">
      <div className="flex items-start gap-3 border-b border-line p-4">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-[18px] font-bold" style={{ background: node.kind === 'project' ? '#1c2a4d' : node.color }}>
          {node.kind === 'project' ? '🏢' : node.name.replace(/^Mr\.\s*/, '').slice(0, 1)}
        </div>
        <div className="min-w-0 flex-1">
          <div className="text-[16px] font-semibold">{node.name}</div>
          <div className="text-[12px] text-muted">{KIND_LABEL[node.kind]} · {node.role}</div>
          {parent && <div className="mt-0.5 text-[11.5px] text-muted">Reports to: <button className="text-accent hover:underline" onClick={() => onPick(parent.from)}>{name(parent.from)}</button></div>}
        </div>
        {editable && !editing && <button onClick={() => setEditing(true)} className="rounded-md bg-white/8 px-2 py-0.5 text-[12px] font-semibold hover:bg-white/14" title="Change rules, limits, names">✏️ Edit</button>}
        <button onClick={onClose} className="rounded-md px-2 text-muted hover:bg-white/8 hover:text-ink">✕</button>
      </div>

      {editing ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[12.5px]">
          {(node.kind === 'worker' || node.kind === 'lead') && <AgentEditor node={node} onDone={done} />}
          {node.kind === 'project' && <ProjectEditor node={node} org={org} onDone={done} />}
          {node.edit?.rulesOf && <RulesEditor node={node} onDone={done} />}
          {node.kind === 'owner' && <OfficeEditor org={org} onDone={done} />}
        </div>
      ) : (
      <div className="min-h-0 flex-1 overflow-y-auto p-4 text-[12.5px] leading-relaxed">
        {node.summary && <p className="mb-3 text-ink/90">{node.summary}</p>}

        {canChat && node.edit?.model !== undefined && <ModelPick node={node} onSaved={() => { fresh = true; reload(); }} />}

        <div className="mb-3 flex flex-wrap gap-1.5 text-[11px]">
          {node.model && !(canChat && node.edit?.model !== undefined) && <span className="rounded-md bg-white/6 px-2 py-0.5">Model: {live?.model ?? node.model}{node.effort ? ` · ${node.effort}` : ''}</span>}
          {live?.model && canChat && node.edit?.model !== undefined && live.model !== node.model && <span className="rounded-md bg-white/6 px-2 py-0.5" title="Model used in the last chat">Last chat: {live.model}</span>}
          {node.dir && <span className="rounded-md bg-white/6 px-2 py-0.5 font-mono">{node.dir}</span>}
          {node.path && <span className="rounded-md bg-white/6 px-2 py-0.5 font-mono">{node.path}</span>}
          {node.rulesFile && <span className="rounded-md bg-white/6 px-2 py-0.5 font-mono text-muted">{node.rulesFile}</span>}
        </div>

        {live && canChat && (
          <div className={`mb-3 rounded-lg px-3 py-2 ${live.working ? 'bg-emerald-500/10 text-emerald-200' : 'bg-white/4 text-muted'}`}>
            {live.working ? <>● Working{live.current ? `: ${live.current}` : ''}{live.helpers ? ` · ${live.helpers} ${live.helpers === 1 ? 'helper' : 'helpers'}` : ''}</> : <>Idle · last active {ago(live.lastActive)}</>}
            <span className="text-muted"> · {live.convs ?? 0} {live.convs === 1 ? 'chat' : 'chats'}</span>
          </div>
        )}

        {/* links */}
        {(ins.length > 0 || outs.length > 0 || asks.length > 0 || members.length > 0) && (
          <div className="mb-3 rounded-lg border border-line p-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted">Links</div>
            {ins.map((e, i) => <Rel key={`i${i}`} color={EDGE_STYLE[e.kind].color} text={`${name(e.from)} → ${EDGE_STYLE[e.kind].name.toLowerCase()}`} onClick={() => onPick(e.from)} />)}
            {outs.map((e, i) => <Rel key={`o${i}`} color={EDGE_STYLE[e.kind].color} text={`${EDGE_STYLE[e.kind].name} → ${name(e.to)}`} onClick={() => onPick(e.to)} />)}
            {members.length > 0 && <div className="mt-1">Team: {members.map((m, i) => <span key={m.id}>{i ? ', ' : ''}<button className="text-accent hover:underline" onClick={() => onPick(m.id)}>{m.name}{m.kind === 'lead' ? ' ★' : ''}</button></span>)}</div>}
            {asks.length > 0 && <div className="mt-1 text-muted">Can ask via ask_teammate: {asks.map((e) => name(e.to)).join(', ')}</div>}
          </div>
        )}

        {/* limits */}
        {node.limits.length > 0 && (
          <div className="mb-3 rounded-lg border border-rose-500/25 bg-rose-500/5 p-3">
            <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-300">Limits</div>
            <ul className="list-disc space-y-1 pl-4">{node.limits.map((l, i) => <li key={i} dangerouslySetInnerHTML={{ __html: inlineMd(l) }} />)}</ul>
          </div>
        )}

        {(node.access.length > 0 || node.rules.length > 0) && (
          <div className="mb-2 flex gap-1 rounded-lg bg-white/4 p-1">
            {(['access', 'rules'] as const).map((t) => (
              <button key={t} onClick={() => setTab(t)} className={`flex-1 rounded-md py-1 text-[12px] font-semibold ${tab === t ? 'bg-white/12' : 'text-muted hover:bg-white/6'}`}>
                {t === 'access' ? `Access (${node.access.length})` : `Rules (${node.rules.length})`}
              </button>
            ))}
          </div>
        )}
        {tab === 'access' && (
          <ul className="space-y-1.5">
            {node.access.map((a, i) => (
              <li key={i} className="flex gap-2 rounded-md bg-white/3 px-2.5 py-1.5">
                <span className={a.ok ? 'text-emerald-400' : 'text-rose-400'}>{a.ok ? '✔' : '✖'}</span>
                <div><div className="font-semibold">{a.label}</div><div className="text-[11.5px] text-muted">{a.detail}</div></div>
              </li>
            ))}
          </ul>
        )}
        {tab === 'rules' && (
          <div className="space-y-1.5">
            {node.rules.length === 0 && <div className="text-muted">No written rules.</div>}
            {node.rules.map((s, i) => (
              <details key={i} open={node.rules.length <= 3} className="rounded-md bg-white/3 px-2.5 py-1.5">
                <summary className="cursor-pointer font-semibold">{s.title}</summary>
                <div className="md mt-1.5 text-[12px] text-ink/85" dangerouslySetInnerHTML={{ __html: renderMarkdown(s.body) }} />
              </details>
            ))}
          </div>
        )}
      </div>
      )}

      {canChat && !editing && (
        <div className="border-t border-line p-3">
          <button onClick={onChat} className="w-full rounded-lg bg-accent py-2 text-[13px] font-semibold text-slate-950 hover:brightness-110">💬 Chat with {node.name}</button>
        </div>
      )}
    </motion.aside>
  );
}

function Rel({ color, text, onClick }: { color: string; text: string; onClick: () => void }) {
  return (
    <button onClick={onClick} className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-white/5">
      <span className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />{text}
    </button>
  );
}

// a small, safe conversion for `code` and **bold** in limit lines
const inlineMd = (s: string) => renderMarkdown(s).replace(/^<p>|<\/p>$/g, '');

/** TopBar button */
export function OrgMapButton() {
  const setOpen = useOrgMap((s) => s.setOpen);
  // “＋ Add AI…” in the chat's model list (web/tasks.js) opens the same AI accounts window too
  const [accounts, setAccounts] = useState(false);
  // no AI is connected (e.g. the first start): the window opens by itself, nothing signs in until you pick an AI
  const [first, setFirst] = useState(false);
  useEffect(() => {
    post<{ accounts: AiAccount[] }>('/api/ai/accounts', {}).then((r) => { if (r.accounts.length && !r.accounts.some((a) => a.connected)) { setFirst(true); setAccounts(true); } }).catch(() => {});
  }, []);
  useEffect(() => { const on = () => setAccounts(true); addEventListener('office:add-ai', on); return () => removeEventListener('office:add-ai', on); }, []);
  return (
    <>
    {accounts && <AccountsPanel first={first} onClose={() => { setAccounts(false); setFirst(false); dispatchEvent(new Event('office:ai-changed')); }} />}
    <button onClick={() => setOpen(true)} className="panel flex h-[38px] items-center gap-1.5 px-3 text-[13px] font-semibold hover:bg-white/8" title="Office map: who reports to whom, rules, access">
      🕸 Map
    </button>
    </>
  );
}

// ---------- editing (written to files: server/orgedit.mjs) ----------
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
const field = 'w-full rounded-md border border-line bg-black/30 px-2 py-1.5 text-[12.5px] text-ink outline-none focus:border-accent/60';
const label = 'mb-1 mt-3 block text-[11px] font-semibold uppercase tracking-wider text-muted';
const btn = 'rounded-md px-3 py-1.5 text-[12.5px] font-semibold';

function useSave(onDone: (removed?: boolean) => void) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async (fn: () => Promise<unknown>, removed = false) => {
    setBusy(true); setErr('');
    try { await fn(); onDone(removed); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setBusy(false); }
  };
  return { busy, err, run };
}

function Buttons({ busy, err, onSave, onCancel, extra }: { busy: boolean; err: string; onSave: () => void; onCancel: () => void; extra?: React.ReactNode }) {
  return (
    <div className="sticky bottom-0 -mx-4 mt-4 border-t border-line bg-[#0b0e16] px-4 pt-3">
      {err && <div className="mb-2 text-rose-300">{err}</div>}
      <div className="flex items-center gap-2">
        <button disabled={busy} onClick={onSave} className={`${btn} bg-accent text-slate-950 hover:brightness-110 disabled:opacity-50`}>{busy ? 'Saving…' : '💾 Save'}</button>
        <button disabled={busy} onClick={onCancel} className={`${btn} bg-white/8 hover:bg-white/14`}>Cancel</button>
        <div className="ml-auto">{extra}</div>
      </div>
    </div>
  );
}

/** List editor: one item per line (limits, routing rules) */
function Lines({ value, onChange, placeholder }: { value: string[]; onChange: (v: string[]) => void; placeholder: string }) {
  return (
    <div className="space-y-1.5">
      {value.map((l, i) => (
        <div key={i} className="flex gap-1.5">
          <textarea className={`${field} resize-none`} rows={Math.max(1, Math.ceil(l.length / 46))} value={l} onChange={(e) => onChange(value.map((x, j) => (j === i ? e.target.value.replace(/\n/g, ' ') : x)))} />
          <button onClick={() => onChange(value.filter((_, j) => j !== i))} className="rounded-md px-2 text-muted hover:bg-rose-500/15 hover:text-rose-300" title="Delete">✕</button>
        </div>
      ))}
      <button onClick={() => onChange([...value, ''])} className="text-[12px] text-accent hover:underline">＋ {placeholder}</button>
    </div>
  );
}

type SectionText = { title: string | null; body: string };
/** Rule sections: heading + text (the .md file of an agent, the Boss, etc.) */
function Sections({ value, onChange }: { value: SectionText[]; onChange: (v: SectionText[]) => void }) {
  return (
    <div className="space-y-2">
      {value.map((s, i) => (
        <div key={i} className="rounded-md border border-line p-2">
          <div className="mb-1.5 flex gap-1.5">
            <input className={field} placeholder={s.title === null ? 'Intro (no heading)' : 'Section heading'} value={s.title ?? ''} disabled={s.title === null}
              onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <button onClick={() => onChange(value.filter((_, j) => j !== i))} className="rounded-md px-2 text-muted hover:bg-rose-500/15 hover:text-rose-300" title="Delete section">✕</button>
          </div>
          <textarea className={`${field} h-28 font-mono text-[11.5px]`} value={s.body} onChange={(e) => onChange(value.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))} />
        </div>
      ))}
      <button onClick={() => onChange([...value, { title: 'New section', body: '' }])} className="text-[12px] text-accent hover:underline">＋ Add section</button>
    </div>
  );
}

// The AI a worker moves to when its own AI hits the plan limit (server/tasks.mjs → onLimit). Off by default, per worker.
const aiOf = (model: string) => (model.startsWith('chatgpt/') ? 'chatgpt' : model.startsWith('gemini/') ? 'gemini' : 'claude');
function LimitFallback({ value, onChange, effort, onEffort, own }: { value: string; onChange: (v: string) => void; effort: string; onEffort: (v: string) => void; own?: string }) {
  return (
    <>
      <span className={label}>When its AI hits the plan limit — move to (AI and effort)</span>
      <div className="flex gap-1.5">
        <div className="min-w-0 flex-1"><AiSelect value={value} onChange={onChange} inherit="Off — wait for the reset" /></div>
        <EffortSelect value={value === 'inherit' ? 'inherit' : effort} onChange={onEffort} inherit="Same" disabled={value === 'inherit'} />
      </div>
      {value !== 'inherit' && own && aiOf(own) === aiOf(value) && <p className="mt-1 text-[11.5px] text-amber-300">This is the same AI account as the worker's own, so it shares the limit and the chat will wait. Pick a model of another AI.</p>}
      <p className="mt-1 text-[11.5px] text-muted">If an AI is picked, the chat moves there at once with the chat so far, and back after the first AI's limit resets. Off: the chat waits and continues by itself after the reset (or stops, if that is turned off in the office settings).</p>
    </>
  );
}

/** Effort (low…max), next to a model list */
function EffortSelect({ value, onChange, inherit, disabled }: { value: string; onChange: (v: string) => void; inherit: string; disabled?: boolean }) {
  return (
    <select className={`${field} !w-[104px] shrink-0 disabled:opacity-40`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}
      title="Effort: how hard the AI thinks before answering. Higher = better on hard tasks, but slower and uses more of the plan.">
      <option value="inherit">{inherit}</option>
      {EFFORTS.map((e) => <option key={e} value={e}>{e}</option>)}
    </select>
  );
}

/** The office's own rules: the Boss's (office/rehber.md), etc. */
function RulesEditor({ node, onDone }: { node: OrgNode; onDone: (removed?: boolean) => void }) {
  const [sections, setSections] = useState<SectionText[]>(node.edit?.sections ?? []);
  const [fallback, setFallback] = useState(node.edit?.limitFallback ?? 'inherit');
  const [fallbackEffort, setFallbackEffort] = useState(node.edit?.limitFallbackEffort ?? 'inherit');
  const { busy, err, run } = useSave(onDone);
  const who = node.edit?.modelAgent;
  const save = () => run(async () => {
    await post('/api/org/rules', { which: node.edit!.rulesOf, sections });
    if (who) await post('/api/org/office', { patch: { agentLimitFallbacks: { [who]: fallback }, agentLimitFallbackEfforts: { [who]: fallback === 'inherit' ? 'inherit' : fallbackEffort } } });
  });
  return (
    <div>
      {who && <LimitFallback value={fallback} onChange={setFallback} effort={fallbackEffort} onEffort={setFallbackEffort} own={node.model} />}
      <span className={label}>Rules</span>
      <Sections value={sections} onChange={setSections} />
      <p className="mt-3 text-[11.5px] text-muted">Changes are written to {node.rulesFile} and apply from the next message.</p>
      <Buttons busy={busy} err={err} onSave={save} onCancel={() => onDone()} />
    </div>
  );
}

// AI choice: Claude, ChatGPT (via OpenAI Codex) and Gemini (via Google Antigravity CLI) models, once signed in (server/providers)
type AiModel = { id: string; name: string; group?: string };
const ADD_AI = '+ai';
function AiSelect({ value, onChange, inherit }: { value: string; onChange: (v: string) => void; inherit?: string }) {
  const [models, setModels] = useState<AiModel[]>([]);
  const [claude, setClaude] = useState<AiModel[]>([]); // the list Claude Code itself offers
  const [accounts, setAccounts] = useState(false); // the AI accounts panel, when “＋ Add AI…” is picked
  const loadModels = () => post<{ models: AiModel[]; claude: AiModel[] }>('/api/ai', {}).then((r) => { setModels(r.models); setClaude(r.claude); }).catch(() => {});
  useEffect(() => { loadModels(); }, []);
  const known = value === 'inherit' || claude.some((m) => m.id === value) || models.some((m) => m.id === value);
  const group = (title: string, list: AiModel[]) => list.length > 0 && <optgroup label={title}>{list.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</optgroup>;
  return (
    <>
    <select className={field} value={value} onChange={(e) => (e.target.value === ADD_AI ? setAccounts(true) : onChange(e.target.value))}>
      {inherit && <option value="inherit">{inherit}</option>}
      {!known && <option value={value}>{value}</option>}
      {group('Claude', claude)}
      {[...new Set(models.map((m) => m.group ?? ''))].map((g) => <Fragment key={g}>{group(g, models.filter((m) => (m.group ?? '') === g))}</Fragment>)}
      <option value={ADD_AI}>＋ Add AI…</option>
    </select>
    {accounts && <AccountsPanel onClose={() => { setAccounts(false); loadModels(); dispatchEvent(new Event('office:ai-changed')); }} />}
    </>
  );
}

// Clicking an agent on the Map: its default AI is picked right there (without opening Edit). New chats and
// chats with no model of their own use this AI from the next message.
// Worker: agents/<agent>.md → model:. The office's own agents (Boss...): office.json → agentModels.
function ModelPick({ node, onSaved }: { node: OrgNode; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // what: 'model' | 'effort'. Effort: agents/<agent>.md → effort:, Boss and Hannah: office.json → agentEfforts
  const save = async (what: 'model' | 'effort', v: string) => {
    setBusy(true); setErr('');
    try {
      if (node.edit?.modelAgent) await post('/api/org/office', { patch: { [what === 'model' ? 'agentModels' : 'agentEfforts']: { [node.edit.modelAgent]: v } } });
      else await post('/api/org/agent', { project: node.project!.slice(2), agent: node.agent, patch: { [what]: v } });
      onSaved();
    } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setBusy(false); }
  };
  return (
    <div className="mb-3">
      <span className={`${label} !mt-0`}>AI and effort — what {node.name} uses by default</span>
      <div className="flex gap-1.5">
        <div className="min-w-0 flex-1"><AiSelect value={node.edit?.model ?? 'inherit'} onChange={(v) => save('model', v)} inherit="Office default" /></div>
        <EffortSelect value={node.edit?.effort ?? 'inherit'} onChange={(v) => save('effort', v)} inherit="Default" />
      </div>
      {(busy || err) && <div className={`mt-1 text-[11.5px] ${err ? 'text-red-300' : 'text-muted'}`}>{err || 'Saving…'}</div>}
    </div>
  );
}

function AgentEditor({ node, onDone }: { node: OrgNode; onDone: (removed?: boolean) => void }) {
  const [name, setName] = useState(node.name);
  const [role, setRole] = useState(node.role);
  const [description, setDescription] = useState(node.edit?.description ?? '');
  const [model, setModel] = useState(node.edit?.model ?? 'inherit');
  const [fallback, setFallback] = useState(node.edit?.limitFallback ?? 'inherit');
  const [effort, setEffort] = useState(node.edit?.effort ?? 'inherit');
  const [fallbackEffort, setFallbackEffort] = useState(node.edit?.limitFallbackEffort ?? 'inherit');
  const [limits, setLimits] = useState<string[]>(node.edit?.limits ?? []);
  const [sections, setSections] = useState(node.edit?.sections ?? []);
  const { busy, err, run } = useSave(onDone);
  const project = node.project!.slice(2);
  const save = () => run(() => post('/api/org/agent', { project, agent: node.agent, patch: { name, role, description, model, effort, limitFallback: fallback, limitFallbackEffort: fallback === 'inherit' ? 'inherit' : fallbackEffort, limits: limits.filter((l) => l.trim()), sections } }));
  const remove = () => { if (confirm(`Remove ${node.name} from the office? The rules file is kept in agents/.removed.`)) run(() => post('/api/org/agent/remove', { project, agent: node.agent }), true); };
  return (
    <div>
      <div className="grid grid-cols-2 gap-2">
        <div><span className={label}>Name</span><input className={field} value={name} onChange={(e) => setName(e.target.value)} /></div>
        <div><span className={label}>Role</span><input className={field} value={role} onChange={(e) => setRole(e.target.value)} /></div>
      </div>
      <span className={label}>AI and effort — what this worker uses</span>
      <div className="flex gap-1.5">
        <div className="min-w-0 flex-1"><AiSelect value={model} onChange={setModel} inherit="Office default" /></div>
        <EffortSelect value={effort} onChange={setEffort} inherit="Default" />
      </div>
      <LimitFallback value={fallback} onChange={setFallback} effort={fallbackEffort} onEffort={setFallbackEffort} own={model !== 'inherit' ? model : node.edit?.model === 'inherit' ? node.model : undefined} />
      <span className={label}>Description — when the Boss gives this agent work</span>
      <textarea className={`${field} h-20`} value={description} onChange={(e) => setDescription(e.target.value)} />
      <span className={`${label} !text-rose-300`}>Limits — things it must never do</span>
      <Lines value={limits} onChange={setLimits} placeholder="Add a limit" />
      <span className={label}>Rules</span>
      <Sections value={sections} onChange={setSections} />
      <p className="mt-3 text-[11.5px] text-muted">Changes are written to the agent's file ({node.rulesFile}) and apply from the next new chat.</p>
      <Buttons busy={busy} err={err} onSave={save} onCancel={() => onDone()} extra={<button onClick={remove} className={`${btn} text-rose-300 hover:bg-rose-500/15`}>🗑 Delete</button>} />
    </div>
  );
}

/** What the New agent form shows for each template in templates/agents/ (scripts/office.mjs has the same labels); unknown ones show their file name. */
const TEMPLATE_LABELS: Record<string, string> = {
  lead: 'lead ★ — splits work between the team', generic: 'generic — any kind of work',
  analyst: 'analyst — data, reports', copywriter: 'copywriter — texts, posts, newsletters', designer: 'designer — visuals, logos, slides',
  marketing: 'marketing — ads, posts, videos', support: 'support — customer replies, FAQs',
  frontend: 'frontend — web screens', backend: 'backend — API, database', ios: 'ios — iPhone app', android: 'android — Android app',
};
/** Dropdown order: lead, generic, the non-developer roles, then the developer ones; templates not listed come last. */
const templateRank = (t: string) => { const i = Object.keys(TEMPLATE_LABELS).indexOf(t); return i < 0 ? 99 : i; };

function ProjectEditor({ node, org, onDone }: { node: OrgNode; org: Org; onDone: (removed?: boolean) => void }) {
  const [routing, setRouting] = useState<string[]>(node.edit?.routing ?? []);
  const [a, setA] = useState({ name: '', role: '', template: 'generic', dir: '', description: '', instructions: '' });
  const { busy, err, run } = useSave(onDone);
  const id = node.edit?.id ?? node.id.slice(2);
  const save = () => run(async () => {
    await post('/api/org/routing', { project: id, room: node.name, lines: routing.filter((l) => l.trim()) });
    if (a.name.trim()) await post('/api/org/agent/add', { project: id, ...a, teamLead: a.template === 'lead' });
  });
  const set = (k: keyof typeof a) => (e: { target: { value: string } }) => setA({ ...a, [k]: e.target.value });
  // Work folder: picked from the folders in the project's own folder; "Other folder…" lets you type one (e.g. a folder not made yet)
  const [folders, setFolders] = useState<string[] | null>(null);
  const [typeDir, setTypeDir] = useState(false);
  useEffect(() => { post<{ folders: string[] }>('/api/org/folders', { project: id }).then((r) => setFolders(r.folders), () => setFolders([])); }, [id]);
  const OTHER = '\u0000other';
  const remove = () => {
    if (confirm(`Remove the room "${node.name}" from the office?\n\nThe project folder${node.path ? ` (${node.path})` : ''} is NOT deleted: only the office's hooks and agents shortcut are taken out of it. The team and their rules are kept in projects/.removed/.`))
      run(() => post('/api/org/project/remove', { project: id }), true);
  };
  return (
    <div>
      <span className={label}>How the Boss routes work to this project</span>
      <p className="mb-2 text-[11.5px] text-muted">E.g. "iOS only → `ios`". The agent's id in backticks.</p>
      <Lines value={routing} onChange={setRouting} placeholder="Add a rule" />
      <div className="mt-5 rounded-lg border border-accent/30 bg-accent/5 p-3">
        <div className="font-semibold">＋ New agent</div>
        <div className="grid grid-cols-2 gap-2">
          <div><span className={label}>Name</span><input className={field} placeholder="Ada" value={a.name} onChange={set('name')} /></div>
          <div><span className={label}>Role</span><input className={field} placeholder="iOS developer" value={a.role} onChange={set('role')} /></div>
          <div className="col-span-2"><span className={label}>Template</span>
            <select className={field} value={a.template} onChange={set('template')}>{[...org.templates].sort((x, y) => templateRank(x) - templateRank(y)).map((t) => <option key={t} value={t}>{TEMPLATE_LABELS[t] ?? t}</option>)}<option value="custom">✎ Custom — write it yourself</option></select></div>
          {a.template === 'custom' && <div className="col-span-2"><span className={label}>Instructions — what it does and how it works</span>
            <textarea className={`${field} h-32`} autoFocus value={a.instructions} onChange={set('instructions')}
              placeholder={'You plan our events: find venues, compare prices, keep the schedule.\nAlways give three options with prices.'} />
            <p className="mt-1 text-[11.5px] text-muted">Your text becomes its rules. The basic limits (only its own folder, no passwords in files) are added by themselves; everything can be changed later with ✏️ Edit.</p></div>}
          <div className="col-span-2"><span className={label}>Work folder</span>
            {folders?.length && !typeDir
              ? <select className={field} value={a.dir} onChange={(e) => (e.target.value === OTHER ? setTypeDir(true) : set('dir')(e))}>
                  <option value="">(whole project)</option>
                  {folders.map((f) => <option key={f} value={f}>{f}/</option>)}
                  <option value={OTHER}>✎ Other folder…</option>
                </select>
              : <div className="flex gap-2">
                  <input className={field} placeholder="(whole project)" value={a.dir} onChange={set('dir')} autoFocus={typeDir} />
                  {typeDir && <button type="button" className="shrink-0 text-[12px] text-accent hover:underline" onClick={() => { setTypeDir(false); setA({ ...a, dir: folders?.includes(a.dir) ? a.dir : '' }); }}>List</button>}
                </div>}
          </div>
        </div>
        <span className={label}>Description — when to give it work</span>
        <textarea className={`${field} h-16`} value={a.description} onChange={set('description')} />
      </div>
      <Buttons busy={busy} err={err} onSave={save} onCancel={() => onDone()} extra={<button onClick={remove} className={`${btn} text-rose-300 hover:bg-rose-500/15`}>🗑 Remove from office</button>} />
    </div>
  );
}

// AI accounts: which account each AI uses in the office (server/providers/accounts.mjs). Claude signs in in Terminal, ChatGPT and Gemini in the browser.
type AiAccount = { id: string; name: string; connected: boolean; expired?: boolean; installed?: boolean; signIn?: string; engine?: string; size?: string; account: string | null; org?: string | null; note: string | null };
function AiAccounts({ first = false }: { first?: boolean }) {
  const [list, setList] = useState<AiAccount[] | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => post<{ accounts: AiAccount[] }>('/api/ai/accounts', {}).then((r) => { setList(r.accounts); return r.accounts; }).catch((e) => { setMsg(String(e.message ?? e)); return null; });
  useEffect(() => { load(); }, []);
  // after “Sign in”: checked every 3 seconds (up to 5 minutes), so “Refresh” is not needed
  const [waiting, setWaiting] = useState<{ id: string; name: string; neverHadAi: boolean } | null>(null);
  useEffect(() => {
    if (!waiting) return;
    let alive = true, timer: ReturnType<typeof setTimeout>;
    const until = Date.now() + 5 * 60_000;
    const check = async () => {
      const now = (await load())?.find((x) => x.id === waiting.id);
      if (!alive) return;
      if (!now?.connected) { if (Date.now() < until) timer = setTimeout(check, 3000); else setWaiting(null); return; }
      setMsg(`✓ ${waiting.name} is connected.`);
      // the very first AI of this office: every worker uses it from now on
      if (waiting.neverHadAi) try {
        const [ai, org] = await Promise.all([post<{ models: AiModel[]; claude: AiModel[] }>('/api/ai', {}), post<Org>('/api/org', {})]);
        const model = (waiting.id === 'claude' ? ai.claude : ai.models).find((m) => aiOf(m.id) === waiting.id);
        if (model && aiOf(org.settings.model ?? '') !== waiting.id) {
          await post('/api/org/office', { patch: { model: model.id } });
          setMsg(`✓ ${waiting.name} is connected. Every worker now uses ${model.name} (to change it: 🕸 Map → You → Edit).`);
        }
      } catch (e) { setMsg(String((e as Error).message ?? e)); }
      dispatchEvent(new Event('office:ai-changed'));
      setWaiting(null);
    };
    timer = setTimeout(check, 3000);
    return () => { alive = false; clearTimeout(timer); };
  }, [waiting]);
  const [busy, setBusy] = useState('');
  const login = async (a: AiAccount) => {
    setMsg('');
    const browser = a.id !== 'claude';
    if (browser && !a.installed && !confirm(`${a.name} runs on ${a.engine}. The office will download it into its own folder (${a.size}), then you sign in with your ${a.name} account in the browser. Continue?`)) return;
    setBusy(a.id);
    if (browser && !a.installed) setMsg(`Downloading ${a.name}, this can take a minute or two…`);
    try {
      const r = await post<{ opened: boolean; command?: string; url?: string }>('/api/ai/login', { id: a.id });
      if (browser) setMsg(r.opened ? `Sign in with your ${a.name} account in the browser, this window notices it by itself.` : `Open this address in a browser: ${r.url}`);
      else setMsg(r.opened ? 'Terminal opened: finish signing in there, this window notices it by itself.' : `Run this in Terminal: ${r.command}`);
      load();
      // “Change account”: already connected, there is nothing to wait for
      if (!a.connected) setWaiting({ id: a.id, name: a.name, neverHadAi: first && !!list && !list.some((x) => x.connected || x.expired) });
    } catch (e) { setMsg(String((e as Error).message ?? e)); } finally { setBusy(''); }
  };
  return (
    <div className="mt-1 space-y-2">
      {list?.map((a) => (
        <div key={a.id} className="rounded-lg border border-line bg-white/[0.03] p-2.5">
          <div className="flex items-center gap-2">
            <span className={`h-2 w-2 rounded-full ${a.connected ? 'bg-emerald-400' : a.expired ? 'bg-rose-400' : 'bg-slate-500'}`} />
            <span className="font-semibold">{a.name}</span>
            <button onClick={() => login(a)} disabled={!!busy} className={`${btn} ml-auto bg-white/8 hover:bg-white/14 disabled:opacity-40`}>
              {busy === a.id ? 'Please wait…' : a.connected ? 'Change account' : a.signIn ?? `Sign in to ${a.name}`}
            </button>
          </div>
          {a.account && <div className="mt-1 text-[12px]">{a.account}{a.org && a.org !== `${a.account}'s Organization` ? ` · ${a.org}` : ''}</div>}
          {a.note && <div className={`mt-1 text-[11.5px] ${a.expired ? 'text-rose-300' : 'text-muted'}`}>{a.note}</div>}
        </div>
      ))}
      <div className="flex items-center gap-2">
        <button onClick={() => { setMsg(''); load(); }} className={`${btn} bg-white/8 hover:bg-white/14`}>Refresh</button>
        {msg && <span className="text-[11.5px] text-muted">{msg}</span>}
      </div>
    </div>
  );
}

// “＋ Add AI…”: the AI accounts in their own window, without opening Edit. On close, new models show up in the list.
function AccountsPanel({ onClose, first = false }: { onClose: () => void; first?: boolean }) {
  useEffect(() => { const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose(); addEventListener('keydown', esc); return () => removeEventListener('keydown', esc); }, []);
  return (
    <div className="fixed inset-0 z-[100] grid place-items-center bg-black/60" onClick={onClose}>
      <div className="w-[440px] max-w-[92vw] rounded-xl border border-line bg-[#14161c] p-4 text-ink shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="mb-1 flex items-center">
          <span className="text-[15px] font-semibold">{first ? 'Connect an AI to start' : 'Add AI'}</span>
          <button onClick={onClose} className="ml-auto text-muted hover:text-ink" title="Close (Esc)">✕</button>
        </div>
        <p className="mb-2 text-[12px] text-muted">{first ? 'Your workers need at least one AI. Pick the one you have an account with; you can add the others later.' : "Sign in to your account once: that AI's models then show up in the list for every worker."}</p>
        <AiAccounts first={first} />
        <div className="mt-3 flex justify-end"><button onClick={onClose} className={`${btn} bg-accent/80 hover:bg-accent`}>Done</button></div>
      </div>
    </div>
  );
}

function OfficeEditor({ org, onDone }: { org: Org; onDone: (removed?: boolean) => void }) {
  const [s, setS] = useState(org.settings);
  const { busy, err, run } = useSave(onDone);
  const set = (k: keyof OfficeSettings) => (e: { target: { value: string } }) => setS({ ...s, [k]: e.target.value });
  return (
    <div>
      <span className={label}>Office name</span><input className={field} value={s.name} onChange={set('name')} />
      <span className={label}>Your name</span><input className={field} value={s.ownerName} onChange={set('ownerName')} />
      <span className={label}>Boss's name</span><input className={field} value={s.bossName} onChange={set('bossName')} />
      <span className={label}>Default AI — for every worker with no AI of its own</span>
      <AiSelect value={s.model} onChange={(model) => setS({ ...s, model })} />
      <span className={label}>AI accounts — which account the office uses</span>
      <AiAccounts />
      {/* an AI's plan limit (server/tasks.mjs → onLimit): the work used to stop until someone wrote again, e.g. at night */}
      <span className={label}>When an AI hits its plan limit</span>
      <label className="mt-1 flex cursor-pointer items-start gap-2">
        <input type="checkbox" className="mt-0.5" checked={s.limitResume} onChange={(e) => setS({ ...s, limitResume: e.target.checked })} />
        <span>Wait for the reset and continue the chat by itself<span className="block text-[11.5px] text-muted">The reset time is read from the AI account. A teammate's request keeps waiting and its answer still comes back. A worker with a backup AI (Map → the worker → Edit) moves to it instead. Off: the work stops until you write again.</span></span>
      </label>
      {org.designs.length > 0 && <>
        <span className={label}>Design</span>
        <select className={field} value={s.design} onChange={set('design')}>{org.designs.map((d) => <option key={d}>{d}</option>)}</select>
      </>}
      <p className="mt-3 text-[11.5px] text-muted">Names and design show after the page reloads. The Boss's rules: office/rehber.md.</p>
      <Buttons busy={busy} err={err} onSave={() => run(() => post('/api/org/office', { patch: s }))} onCancel={() => onDone()} />
    </div>
  );
}

function AddProject({ onDone }: { onDone: (id?: string) => void }) {
  const [room, setRoom] = useState('');
  // the project's folder: a new empty folder or an existing folder on this computer (your code)
  const [kind, setKind] = useState<'new' | 'existing'>('new');
  const [folder, setFolder] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async () => {
    setBusy(true); setErr('');
    try { const r = await post<{ id: string }>('/api/org/project/add', { room, folder: kind === 'new' ? 'new' : folder }); onDone(r.id); } catch (e) { setErr(String((e as Error).message ?? e)); } finally { setBusy(false); }
  };
  const pick = async () => {
    setErr('');
    try {
      const r = await post<{ path?: string; cancelled?: boolean; unsupported?: boolean; error?: string }>('/api/org/folder/pick', {});
      if (r.path) setFolder(r.path);
      else if (r.unsupported) setErr('No folder picker on this system: type the folder\'s full path.');
      else if (r.error) setErr(r.error);
    } catch (e) { setErr(String((e as Error).message ?? e)); }
  };
  const radio = (k: 'new' | 'existing', title: string, sub: string) => (
    <label className={`mt-2 flex cursor-pointer gap-2 rounded-lg border p-2.5 ${kind === k ? 'border-accent/70 bg-accent/10' : 'border-line bg-white/[0.03]'}`}>
      <input type="radio" className="mt-0.5" checked={kind === k} onChange={() => setKind(k)} />
      <span><span className="font-semibold">{title}</span><span className="block text-[11.5px] text-muted">{sub}</span></span>
    </label>
  );
  return (
    <motion.aside initial={{ x: 40, opacity: 0 }} animate={{ x: 0, opacity: 1 }} className="w-[440px] shrink-0 border-l border-line bg-[#0b0e16] p-4 text-[12.5px]">
      <div className="text-[16px] font-semibold">＋ New project (room)</div>
      <span className={label}>Room name</span>
      <input autoFocus className={field} placeholder="Mobile App" value={room} onChange={(e) => setRoom(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <span className={label}>Project folder</span>
      {radio('new', '🆕 New empty folder', `Created in workspace/: for a project starting from scratch`)}
      {radio('existing', '📁 Existing folder on this computer', 'If you already have code: the workers work in that folder')}
      {kind === 'existing' && (
        <div className="mt-2 flex gap-2">
          <input className={`${field} !mt-0 flex-1`} placeholder="/Users/you/Projects/app" value={folder} onChange={(e) => setFolder(e.target.value)} />
          <button onClick={pick} className={`${btn} shrink-0 bg-white/8 hover:bg-white/14`}>Choose…</button>
        </div>
      )}
      <p className="mt-3 text-muted">Once the room exists, select it on the Map and add workers with "✏️ Edit".</p>
      {err && <div className="mt-2 text-rose-300">{err}</div>}
      <div className="mt-4 flex gap-2">
        <button disabled={busy || !room.trim() || (kind === 'existing' && !folder.trim())} onClick={save} className={`${btn} bg-accent text-slate-950 disabled:opacity-50`}>Create</button>
        <button onClick={() => onDone()} className={`${btn} bg-white/8 hover:bg-white/14`}>Cancel</button>
      </div>
    </motion.aside>
  );
}
