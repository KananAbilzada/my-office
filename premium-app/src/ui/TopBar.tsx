import { office, personOf, LEAD } from '../myoffice/config';
import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useOffice, type CameraPreset } from '../store/useOffice';
import { SHOTS } from '../scene/shots';
import { OrgMapButton } from './OrgMap';

const PRESET_LABEL: Record<CameraPreset, string> = { overview: 'Overview', workspace: 'Workspace', meeting: 'Meeting room', manager: personOf(LEAD)?.name ?? 'Boss', lounge: 'Rest room', kitchen: 'Kitchen',
  // My Office: the old Cyber Security view looks at the first project's team room (no tab: the Workspace view shows it)
  security: office().projects[0]?.room ?? 'Team' };
// My Office: one Workspace tab; the project rooms are inside it
const TAB_ORDER: CameraPreset[] = ['overview', 'workspace', 'meeting', 'manager', 'lounge', 'kitchen'];

const post = async (path: string) => {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-office-ui': '1' }, body: '{}' });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
};

const RestartIcon = ({ spin }: { spin?: boolean }) => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
    className={spin ? 'animate-spin' : ''} aria-hidden="true">
    <path d="M21 12a9 9 0 1 1-2.64-6.36" /><path d="M21 3v6h-6" />
  </svg>
);

/** Settings → ↻ icon: restarts the office server, e.g. after the server code changes.
 *  Hover shows what it does; if chats are working it asks first. The page reloads by itself. */
function RestartServer() {
  const [state, setState] = useState<'idle' | 'confirm' | 'restarting' | 'error'>('idle');
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');

  const restart = async () => {
    setState('restarting');
    try {
      await post('/api/service/restart');
      // the server goes down and comes back (~2 s; longer if it installs or builds something new): reload the page once it answers again
      const t0 = Date.now();
      await new Promise((r) => setTimeout(r, 1500));
      for (;;) {
        const up = await fetch('/config', { cache: 'no-store' }).then((r) => r.ok, () => false);
        if (up) return void location.reload();
        if (Date.now() - t0 > 300_000) throw new Error('The server did not come back within 5 minutes');
        await new Promise((r) => setTimeout(r, 1000));
      }
    } catch (e) { setError((e as Error).message); setState('error'); }
  };

  const click = async () => {
    if (state === 'restarting') return;
    if (state !== 'idle') return setState('idle');
    try {
      const s = await post('/api/service');
      if (!s.service) throw new Error('This server cannot restart itself: restart it where it was started.');
      setBusy(s.busy);
      if (s.busy) setState('confirm'); else await restart();
    } catch (e) { setError((e as Error).message); setState('error'); }
  };

  const tip = state === 'restarting' ? 'Restarting…' : 'Restart server';
  return (
    <div className="mt-2">
      <div className="flex items-center justify-between">
        <span>Server</span>
        <div className="group relative">
          <button onClick={click} disabled={state === 'restarting'} aria-label={tip}
            className={`flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/12 ${state === 'restarting' ? 'text-accent' : ''}`}>
            <RestartIcon spin={state === 'restarting'} />
          </button>
          <div className="pointer-events-none absolute right-0 top-8 z-50 whitespace-nowrap rounded-md bg-black/85 px-2 py-1 text-[11.5px] opacity-0 transition-opacity group-hover:opacity-100">
            {tip}
          </div>
        </div>
      </div>
      {state === 'confirm' && (
        <div className="mt-1.5 text-[11.5px]">
          <div className="mb-1.5 text-amber-200/90">⚠ {busy} chat{busy > 1 ? 's are' : ' is'} working and will be cut off.</div>
          <div className="flex gap-1.5">
            <button onClick={restart} className="flex-1 rounded-md bg-amber-500/25 py-1 font-semibold text-amber-200 hover:bg-amber-500/35">Restart</button>
            <button onClick={() => setState('idle')} className="flex-1 rounded-md bg-white/6 py-1 hover:bg-white/12">Cancel</button>
          </div>
        </div>
      )}
      {state === 'error' && <button onClick={() => setState('idle')} className="mt-1.5 w-full text-left text-[11.5px] text-red-300" title="Close">✖ {error}</button>}
    </div>
  );
}

type Version = { clone: boolean; number?: string; next?: string | null; version?: string | null; offline?: boolean; label: string | null };

/** The office's version, for the Update button and Settings → Version. An update is `git pull`; then the office installs what
 *  changed and restarts by itself. It looks for one when the page opens, when the office has restarted and on ↻ in Settings,
 *  never on a timer. Working chats are not cut off: the restart waits for them. */
function useUpdate() {
  const live = useOffice((s) => s.liveStatus === 'open');
  const [state, setState] = useState<'none' | 'available' | 'pulling' | 'waiting' | 'restarting' | 'error'>('none');
  const [news, setNews] = useState<string[]>([]);
  const [busy, setBusy] = useState(0);
  const [error, setError] = useState('');
  const [version, setVersion] = useState<Version | null>(null);
  const [checking, setChecking] = useState(false);
  const working = useRef(false); // an update is running on this page

  // the new version is here: follow the restart, then load the new page
  const follow = async (started?: number) => {
    working.current = true;
    setState('waiting');
    for (let down = 0; ;) {
      const s = await post('/api/service').catch(() => null);
      if (s) {
        down = 0;
        started ??= s.started;
        if (s.started !== started) return void location.reload();
        setBusy(s.busy);
        setState('waiting');
      } else {
        down ||= Date.now();
        setState('restarting');
        if (Date.now() - down > 600_000) { working.current = false; setError('The office did not come back within 10 minutes. Start it again where you started it.'); return setState('error'); }
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
  };

  const check = async () => {
    if (working.current) return;
    setChecking(true);
    try {
      const u = await post('/api/update');
      if (working.current) return;
      setVersion(u);
      if (u.pending) return void follow();
      setNews(u.news);
      setState(u.available ? 'available' : 'none');
    } catch { /* the office is not reachable: the badge at the top left says so */ } finally { setChecking(false); }
  };
  useEffect(() => { if (live) void check(); }, [live]);

  const install = async () => {
    if (working.current) return;
    working.current = true;
    setState('pulling');
    try {
      const { started } = await post('/api/service');
      await post('/api/update/install');
      await follow(started);
    } catch (e) { working.current = false; setError((e as Error).message); setState('error'); }
  };

  const running = state !== 'none' && state !== 'available' && state !== 'error';
  return { state, running, news, busy, error, version, checking, check, install };
}
type Update = ReturnType<typeof useUpdate>;

/** Shown only when GitHub has a newer version: one click installs it. */
function UpdateOffice({ state, running, news, busy, error, version, install }: Update) {
  if (state === 'none') return null;
  const update = version?.next ? `Update ${version.next}` : 'Update';
  const label = { available: update, pulling: 'Downloading…', waiting: busy ? 'Waiting…' : 'Updating…', restarting: 'Installing…', error: update }[state];
  return (
    <div className="group relative">
      <button onClick={install} disabled={running}
        className={`panel flex h-[38px] items-center gap-1.5 px-3 text-[13px] font-semibold text-emerald-300 ${running ? '' : 'hover:bg-white/8'}`}>
        {running ? <RestartIcon spin /> : <span aria-hidden="true">⬆</span>} {label}
      </button>
      <div role="status" className={`panel absolute right-0 top-11 z-50 w-72 p-3 text-[12px] transition-opacity ${running || state === 'error' ? '' : 'pointer-events-none opacity-0 group-hover:opacity-100'}`}>
        {state === 'available' && (
          <>
            <div className="mb-1 font-semibold">{version?.next ? `Version ${version.next} is ready` : 'A new version is ready'}{version?.next && version.number && <span className="font-normal text-muted"> · you have {version.number}</span>}</div>
            <ul className="mb-1.5 list-disc pl-4 text-muted">{news.map((n, i) => <li key={i}>{n}</li>)}</ul>
            <div className="text-muted">Click to install it. Your agents, projects and chats stay as they are.</div>
          </>
        )}
        {state === 'pulling' && 'Getting the new version…'}
        {state === 'waiting' && (busy
          ? `The new version is here. The office restarts when ${busy === 1 ? 'the chat that is working now finishes' : `the ${busy} chats that are working now finish`}.`
          : 'The new version is here. The office restarts in a few seconds.')}
        {state === 'restarting' && 'Installing the new version. This can take a few minutes; the page then opens by itself.'}
        {state === 'error' && <span className="text-red-300">✖ {error}</span>}
      </div>
    </div>
  );
}

/** Settings → Version: always there, so "no Update button" is never a question. */
function VersionRow({ state, running, version, checking, check, install }: Update) {
  if (!version) return null;
  const date = version.version && new Date(`${version.version}T12:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  const isNew = state === 'available' || state === 'error';
  const [text, tip] = !version.clone ? [version.label ?? 'Updated by hand', 'This office does not update from GitHub, so it has no Update button']
    : running ? ['Updating…', 'The new version is being installed']
    : checking ? ['Checking…', 'Looking for a new version on GitHub']
    : version.offline ? ['Could not check', 'GitHub could not be reached. Check the internet and try again']
    : ['✓ Up to date', 'This is the newest version'];
  return (
    <div className="mt-2 flex items-center justify-between gap-2 whitespace-nowrap">
      <span title={version.version ? `This version is from ${version.version}` : undefined}>Version{version.number ? ` ${version.number}` : date && <span className="text-muted"> · {date}</span>}</span>
      <div className="flex items-center gap-1">
        {isNew && version.clone
          ? <button onClick={install} className="rounded-md bg-emerald-400/15 px-2 py-1 font-semibold text-emerald-300 hover:bg-emerald-400/25" title="Install the new version">⬆ Update{version.next && ` ${version.next}`}</button>
          : <span className={text.startsWith('✓') ? 'text-emerald-300' : 'text-muted'} title={tip}>{text}</span>}
        {version.clone && !isNew && !running && (
          <button onClick={check} disabled={checking} aria-label="Check for a new version" title="Check for a new version"
            className="flex h-7 w-7 items-center justify-center rounded-md hover:bg-white/12"><RestartIcon spin={checking} /></button>
        )}
      </div>
    </div>
  );
}

/** Data source and simulation speed live in a small settings menu, out of the way. */
function Settings({ update }: { update: Update }) {
  const s = useOffice();
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="panel flex h-[38px] w-[38px] items-center justify-center text-[16px] hover:bg-white/8" title="Settings">⚙</button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
            className="panel absolute right-0 top-11 z-50 w-64 p-3 text-[12.5px]">
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Agent source</div>
            <select value={s.source} onChange={(e) => s.setSource(e.target.value as 'demo' | 'claude-code')}
              className="mb-3 w-full rounded-lg border border-line bg-black/30 px-2 py-1.5 outline-none">
              <option value="demo">Built-in team</option>
              <option value="claude-code">Claude Code (live hooks)</option>
            </select>
            {s.adapter.can.speed && (
              <>
                <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted">Speed</div>
                <div className="mb-3 flex gap-1">
                  {[1, 2, 4].map((x) => (
                    <button key={x} onClick={() => s.setSpeed(x)} className={`flex-1 rounded-md py-1 font-semibold ${s.speed === x ? 'bg-white/14' : 'bg-white/5 text-muted hover:bg-white/10'}`}>{x}×</button>
                  ))}
                </div>
                <button onClick={() => s.setRunning(!s.running)} className="mb-3 w-full rounded-md bg-white/6 py-1.5 font-semibold hover:bg-white/12">
                  {s.running ? 'Freeze the office' : 'Unfreeze the office'}
                </button>
              </>
            )}
            <label className="mb-2 flex cursor-pointer items-center justify-between" title="Turns off shading (AO) and glow (bloom); 1× pixels, 30 frames/s. Keeps the laptop cooler.">
              <span>Light graphics (cooler, saves battery)</span>
              <input type="checkbox" checked={s.lite} onChange={(e) => s.setLite(e.target.checked)} />
            </label>
            <label className="flex cursor-pointer items-center justify-between">
              <span>Read replies aloud</span>
              <input type="checkbox" checked={s.voiceOn} onChange={(e) => s.setVoice(e.target.checked)} />
            </label>
            <RestartServer />
            <VersionRow {...update} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Camera shots for recording: the UI hides while one plays, Esc stops it. */
function Shots() {
  const playShot = useOffice((s) => s.playShot);
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="panel flex h-[38px] items-center gap-1.5 px-3 text-[13px] font-semibold hover:bg-white/8" title="Camera shots for video">🎬 Shots</button>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
            className="panel absolute right-0 top-11 z-50 w-64 p-2 text-[12.5px]">
            {SHOTS.map((sh) => (
              <button key={sh.id} onClick={() => { setOpen(false); playShot(sh.id); }}
                className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left hover:bg-white/10">
                <span>{sh.label}</span><span className="text-muted">{sh.seconds}s</span>
              </button>
            ))}
            <div className="px-2 pt-1.5 text-[11px] text-muted">The interface hides during a shot. Esc stops it.</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function TopBar() {
  const s = useOffice();
  const update = useUpdate();
  return (
    <header className="pointer-events-auto flex flex-wrap items-center gap-2 px-4 pt-3">
      <div className="panel flex items-center gap-3 px-3 py-2">
        <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-indigo-400 to-fuchsia-500 text-sm font-black text-slate-950">AI</div>
        <div className="leading-tight">
          <div className="text-[14px] font-bold">{office().name}</div>
          <div className="flex items-center gap-1.5 text-[11px] text-muted"><span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />{Object.values(s.agents).filter((a) => !a.vacant).length} agents online</div>
        </div>
        {!s.adapter.isSimulated && (
          <span className="ml-1 rounded-md border border-emerald-400/40 bg-emerald-400/15 px-2 py-1 text-[11px] font-bold tracking-wide text-emerald-300">
            LIVE · CLAUDE CODE {s.liveStatus === 'open' ? '● connected' : s.liveStatus === 'error' ? '○ not reachable' : '…'}
          </span>
        )}
      </div>

      <div className="panel flex items-center gap-1 p-1">
        {(['overview', 'life'] as const).map((m) => (
          <button key={m} onClick={() => s.setMode(m)}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-semibold transition ${s.mode === m ? 'bg-accent text-slate-950' : 'text-ink hover:bg-white/8'}`}>
            {m === 'overview' ? 'Overview' : 'Walk in'}
          </button>
        ))}
      </div>

      {s.mode === 'overview' && (
        <div className="panel flex items-center gap-1 p-1">
          {TAB_ORDER.map((p) => (
            <button key={p} onClick={() => s.goPreset(p)}
              className={`rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition ${s.preset === p ? 'bg-white/14 text-ink' : 'text-muted hover:bg-white/8 hover:text-ink'}`}>
              {PRESET_LABEL[p]}
            </button>
          ))}
        </div>
      )}
      {s.mode === 'life' && (
        <div className="panel flex items-center gap-1 p-1">
          {(['third', 'first'] as const).map((c) => (
            <button key={c} onClick={() => s.setCameraStyle(c)}
              className={`rounded-lg px-2.5 py-1.5 text-[12px] font-medium transition ${s.cameraStyle === c ? 'bg-white/14 text-ink' : 'text-muted hover:bg-white/8'}`}>
              {c === 'third' ? '3rd person' : '1st person'}
            </button>
          ))}
        </div>
      )}

      <div className="ml-auto flex items-center gap-2">
        {s.mode === 'overview' && <Shots />}
        <UpdateOffice {...update} />
        <OrgMapButton />
        <Settings update={update} />
      </div>
    </header>
  );
}
