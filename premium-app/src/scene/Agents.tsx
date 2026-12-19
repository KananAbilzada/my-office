// Walks each agent to wherever the data source wants it, and animates the right pose.
import { cardHosts, cardsChanged } from '../myoffice/TaskBridge';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { useOffice } from '../store/useOffice';
import { AGENT_IDS, type Agent, type AgentId } from '../core/types';
import { STATUS_COLOR, STATUS_LABEL } from '../core/agents';
import type { Pose } from './Avatar';
import { SyntyAvatar } from './SyntyAvatar';
import { COFFEE_SPOTS, DESKS, MEETING_SEATS, SOC_SPOTS, WHITEBOARD_SPOT, behindChair, deskSeat, visitSpot, type Spot } from '../world/layout';

import { findPath, CORNER, type P } from '../world/nav';
import { agentBodies, nearby, player, bodies, stepAround } from '../world/runtime';
import { labelPortal } from './labels';

import { personOf, gender, LEAD } from '../myoffice/config';
import { delivered, errandOf, onErrands } from '../myoffice/handoff';

/** Seconds standing at a teammate's desk, handing over the request paper. */
const GIVE = 1.6;

// My Office: each person's Synty character comes from project.json ("model", without the SK_Chr_ prefix).
const modelOf = (id: string) => {
  const p = personOf(id);
  if (p?.model) return `SK_Chr_${p.model}`;
  return p && gender(p) === 'f' ? 'SK_Chr_Developer_Female_01' : 'SK_Chr_Developer_Male_01';
};

function spotFor(a: Agent): { spot: Spot; seated: boolean } {
  switch (a.place) {
    case 'meeting': return { spot: MEETING_SEATS[a.seat ?? 0], seated: true };
    case 'whiteboard': return { spot: WHITEBOARD_SPOT, seated: false };
    case 'coffee': return { spot: COFFEE_SPOTS[AGENT_IDS.indexOf(a.id) % COFFEE_SPOTS.length], seated: false };
    case 'security': return { spot: SOC_SPOTS[AGENT_IDS.indexOf(a.id) % SOC_SPOTS.length], seated: false };
    case 'visit': return { spot: visitSpot(a.visiting ?? LEAD), seated: false };
    default: return { spot: deskSeat(a.id), seated: true };
  }
}

const LABEL_STYLE = { pointerEvents: 'none' } as const;

const angleLerp = (a: number, b: number, k: number) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

function AgentFigure({ id }: { id: AgentId }) {
  const agent = useOffice((s) => s.agents[id]);
  const selected = useOffice((s) => s.selectedId === id);
  const speed = useOffice((s) => s.speed);
  const select = useOffice((s) => s.select);
  const lastLine = useOffice((s) => {
    for (let i = s.messages.length - 1; i >= 0; i--) {
      const m = s.messages[i];
      if (m.from === id) return m.text;
    }
    return '';
  });
  const group = useRef<THREE.Group>(null!);
  const pose = useRef<Pose>({ mode: 'sit', talking: false });
  const path = useRef<P[]>([]);
  const target = useRef<{ spot: Spot; seated: boolean }>(spotFor(agent));
  // My Office: asking a teammate (ask_teammate) — this person gets up, walks the paper to their desk,
  // hands it over (their session starts then) and walks back. Overrides wherever the data source wants them.
  const [errand, setErrand] = useState(() => errandOf(id));
  useEffect(() => onErrands(() => setErrand(errandOf(id))), [id]);
  const giving = useRef(0);
  const stuck = useRef(0); // seconds standing short of the spot, with no way to it (see useFrame)
  useEffect(() => {
    giving.current = 0;
    if (!errand) return;
    if (!DESKS[errand.key]) { delivered(errand); return; } // the teammate has no desk here
    // never stuck holding the paper: if the way is blocked, it is handed over anyway
    const t = setTimeout(() => delivered(errand), 40_000);
    return () => clearTimeout(t);
  }, [errand]);

  const { spot, seated } = errand && DESKS[errand.key] ? { spot: behindChair(errand.key), seated: false } : spotFor(agent);
  const key = `${spot.x},${spot.z},${spot.rot}`;
  // My Office: take up floor space, so nobody walks through this person
  useEffect(() => {
    const b = agentBodies[id];
    bodies.add(b);
    return () => { bodies.delete(b); };
  }, [id]);
  const setArrived = (v: boolean) => {
    if (useOffice.getState().agents[id].arrived !== v) useOffice.getState().dispatch({ type: 'agent.patch', id, patch: { arrived: v } });
  };
  useEffect(() => {
    target.current = { spot, seated };
    const b = agentBodies[id];
    if (Math.hypot(b.x - spot.x, b.z - spot.z) > 0.05) {
      path.current = findPath(b, spot);
      setArrived(false);
    } else if (!path.current.length) {
      setArrived(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    const b = agentBodies[id];
    const st = useOffice.getState();

    // Someone came to talk: stop, turn to them, and stay until the conversation ends.
    const near = st.mode === 'life' && Math.hypot(player.x - b.x, player.z - b.z) < 2.2;
    const engaged = st.mode === 'life' && (st.chatWith === id || (near && nearby.kind === 'agent' && nearby.id === id));
    const walking = path.current.length > 0;

    if (engaged && (walking || !target.current.seated)) {
      b.rot = angleLerp(b.rot, Math.atan2(player.x - b.x, player.z - b.z), 1 - Math.exp(-dt * 8));
      pose.current.mode = 'stand';
    } else if (walking) {
      const walkSpeed = 1.5 * Math.min(Math.max(speed, 1), 3);
      const next = path.current[0];
      const dx = next.x - b.x, dz = next.z - b.z;
      const dist = Math.hypot(dx, dz);
      const step = walkSpeed * dt;
      const last = path.current.length === 1;
      if (dist <= step || (!last && dist < CORNER)) {
        // a corner only needs passing near (a dodge may have moved them off it), but close (CORNER): no cutting past furniture
        if (last) { b.x = next.x; b.z = next.z; }
        path.current.shift();
        // arrived only at the spot itself: a path that ended short of it is finished below (never sitting on the floor)
        if (!path.current.length && Math.hypot(b.x - target.current.spot.x, b.z - target.current.spot.z) < 0.05) setArrived(true);
      } else if (last && dist < 0.8) {
        // the last few steps to the seat: straight in, no dodging
        b.x += (dx / dist) * step;
        b.z += (dz / dist) * step;
        b.rot = angleLerp(b.rot, Math.atan2(dx, dz), 1 - Math.exp(-dt * 12));
      } else {
        // My Office: step round anyone in the way, never through a wall
        const n = stepAround(b, next.x, next.z, step);
        const mx = n.x - b.x, mz = n.z - b.z;
        if (n.blocked) path.current = findPath(b, target.current.spot);
        else {
          b.x = n.x; b.z = n.z;
          if (Math.abs(mx) + Math.abs(mz) > 1e-5) b.rot = angleLerp(b.rot, Math.atan2(mx, mz), 1 - Math.exp(-dt * 12));
        }
        // hemmed in (between a cubicle panel and a desk, or pushed back by someone sitting right there): walking on the
        // spot for 3 s → the person is put in their place instead of marching there for ever
        stuck.current = n.blocked || Math.hypot(mx, mz) < step * 0.25 ? stuck.current + dt : 0;
        if (stuck.current > 3) {
          const s = target.current.spot;
          Object.assign(b, { x: s.x, z: s.z, rot: s.rot });
          path.current = [];
          stuck.current = 0;
          setArrived(true);
        }
      }
      pose.current.mode = 'walk';
    } else if (Math.hypot(b.x - target.current.spot.x, b.z - target.current.spot.z) > 0.05) {
      // My Office: the path ended short of the spot (the way was blocked, or the walk began in a pocket of floor
      // by a cubicle after handing over a paper). Nobody sits or works on the floor: the last metre is walked
      // straight in; from farther, a new way is looked for, and if there is none the person is put in their place.
      const spot = target.current.spot;
      const dx = spot.x - b.x, dz = spot.z - b.z, dist = Math.hypot(dx, dz);
      if (dist < 1) {
        const step = 1.5 * Math.min(Math.max(speed, 1), 3) * dt;
        if (dist <= step) { b.x = spot.x; b.z = spot.z; setArrived(true); }
        else { b.x += (dx / dist) * step; b.z += (dz / dist) * step; b.rot = angleLerp(b.rot, Math.atan2(dx, dz), 1 - Math.exp(-dt * 12)); }
        pose.current.mode = 'walk';
      } else {
        stuck.current += dt;
        if (stuck.current > 6) { b.x = spot.x; b.z = spot.z; b.rot = spot.rot; stuck.current = 0; setArrived(true); }
        else if (stuck.current > 1.5 && Math.floor((stuck.current - dt) / 1.5) !== Math.floor(stuck.current / 1.5)) {
          const p = findPath(b, spot);
          const end = p[p.length - 1];
          if (end && Math.hypot(end.x - spot.x, end.z - spot.z) < 1) { path.current = p; stuck.current = 0; }
        }
        pose.current.mode = 'stand';
      }
    } else {
      stuck.current = 0;
      if (!st.agents[id].arrived && Math.hypot(b.x - target.current.spot.x, b.z - target.current.spot.z) < 0.05) setArrived(true);
      // at the teammate's desk with the paper: hand it over, then the errand ends and they head back
      if (errand && !target.current.seated && Math.hypot(b.x - target.current.spot.x, b.z - target.current.spot.z) < 0.3) {
        giving.current += dt;
        if (giving.current >= GIVE) { giving.current = -1e9; delivered(errand); }
      }
      b.rot = angleLerp(b.rot, target.current.spot.rot, 1 - Math.exp(-dt * 8));
      const working = agent.status === 'working' && agent.place === 'desk' && st.chatWith !== id;
      pose.current.mode = target.current.seated ? (working ? 'type' : 'sit') : 'stand';
    }
    pose.current.talking = agent.speaking || (!!errand && giving.current > 0);
    pose.current.gesture = agent.place === 'coffee' && !walking ? 'drink' : agent.status === 'completed' && !walking ? 'clap' : engaged && !target.current.seated ? 'wave' : null;
    group.current.position.set(b.x, 0, b.z);
    group.current.rotation.y = b.rot;
  });

  const ring = useMemo(() => new THREE.MeshBasicMaterial({ color: agent.color, transparent: true, opacity: 0.85, toneMapped: false }), [agent.color]);
  const click = (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); select(id); };
  // stable ref: an inline callback runs on every render, which rebuilt the cards (and lost typed answers)
  const cardHost = useCallback((el: HTMLDivElement | null) => {
    if (el) cardHosts.set(id, el); else cardHosts.delete(id);
    cardsChanged();
  }, [id]);

  return (
    <group ref={group} onClick={click} onPointerOver={() => (document.body.style.cursor = 'pointer')} onPointerOut={() => (document.body.style.cursor = '')}>
      <SyntyAvatar model={modelOf(id)} pose={pose} wear={errand ? ['Nametag', 'Paper'] : ['Nametag']} />
      {/* invisible, larger hit box */}
      <mesh position={[0, 0.9, 0]} visible={false}>
        <boxGeometry args={[0.7, 1.8, 0.7]} />
      </mesh>
      {selected && (
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]} material={ring}>
          <ringGeometry args={[0.5, 0.6, 48]} />
        </mesh>
      )}
      <Html portal={labelPortal} position={[0, 2.2, 0]} center distanceFactor={9} zIndexRange={[20, 0]} style={LABEL_STYLE}>
        <div className="flex flex-col items-center gap-1 select-none">
          {/* My Office: permission and question cards over the asking person's head (TaskBridge / web/tasks.js) */}
          <div className="person-cards" style={{ pointerEvents: 'auto' }} onClick={(e) => e.stopPropagation()}
            ref={cardHost} />
          {agent.speaking && lastLine && (
            <div className="max-w-[260px] rounded-xl bg-white/95 px-3 py-1.5 text-[13px] leading-snug text-slate-900 shadow-lg" style={{ width: 'max-content' }}>
              {lastLine.length > 110 ? lastLine.slice(0, 108) + '…' : lastLine}
            </div>
          )}
          <div className="flex items-center gap-1.5 whitespace-nowrap rounded-full border border-white/10 bg-slate-950/80 px-2.5 py-1 text-[12px] font-semibold text-white shadow">
            <span className="h-2 w-2 rounded-full" style={{ background: STATUS_COLOR[agent.status], boxShadow: `0 0 8px ${STATUS_COLOR[agent.status]}` }} />
            {agent.name}
            <span className="font-normal text-slate-400">· {STATUS_LABEL[agent.status]}</span>
          </div>
        </div>
      </Html>
    </group>
  );
}

export function Agents() {
  const ids = useOffice((s) => AGENT_IDS.filter((id) => !s.agents[id].vacant).join(','));
  // An empty seat must not block anyone walking around, so its body waits far away; when someone takes
  // the seat they start at their desk. Done before the figures mount, so they read the right spot.
  const here = ids.split(',');
  for (const id of AGENT_IDS) {
    const b = agentBodies[id];
    if (!here.includes(id)) Object.assign(b, { x: 1e4, z: 1e4 });
    else if (b.x > 1e3) { const s = deskSeat(id); Object.assign(b, { x: s.x, z: s.z, rot: s.rot }); }
  }
  return <>{ids.split(',').filter(Boolean).map((id) => <AgentFigure key={id} id={id as AgentId} />)}</>;
}
