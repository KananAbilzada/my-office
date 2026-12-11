// The rest of the staff: people who work in the office but are not agents.
// They sit at their cubicles, chat in the kitchen and the lounge, and a few walk around.
import { useEffect, useRef } from 'react';
import { useFrame, type ThreeEvent } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import * as THREE from 'three';
import { SyntyAvatar, type Wearable } from './SyntyAvatar';
import type { Gesture, Pose, PoseMode } from './Avatar';
import type { Palette } from './assets';
import { STAFF_DESKS, SOC_DESKS, type Spot } from '../world/layout';
import { Cleaner } from './Cleaner';
import { findPath, CORNER, type P } from '../world/nav';
import { walkers, bodies, stepAround } from '../world/runtime';
import { labelPortal } from './labels';
import { useOffice } from '../store/useOffice';

interface Still { kind: 'still'; model: string; palette?: Palette; at: Spot; mode: PoseMode; talking?: boolean; gesture?: Gesture; wear?: Wearable[]; label?: string }

/** My Office: clicking anyone (not only agents) flies the camera in close to them. */
export const focusOn = (x: number, z: number) => (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); useOffice.getState().focusAt(x, z); };
export const hover = { onPointerOver: () => (document.body.style.cursor = 'pointer'), onPointerOut: () => (document.body.style.cursor = '') };
/** An invisible, larger hit box, as on the agents. */
export const HitBox = ({ h = 1.8, w = 0.7 }: { h?: number; w?: number }) => (
  <mesh position={[0, h / 2, 0]} visible={false}><boxGeometry args={[w, h, w]} /></mesh>
);
export function NameTag({ text, y = 2.2 }: { text: string; y?: number }) {
  return (
    <Html portal={labelPortal} position={[0, y, 0]} center distanceFactor={9} zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
      <div className="whitespace-nowrap rounded-full border border-white/10 bg-slate-950/80 px-2.5 py-1 text-[12px] font-semibold text-white shadow select-none">{text}</div>
    </Html>
  );
}
interface Walker { kind: 'walk'; model: string; palette?: Palette; wear?: Wearable[]; stops: { at: Spot; wait: number; gesture?: Gesture; talking?: boolean }[] }
type Npc = Still | Walker;

const seat = (d: { x: number; z: number }): Spot => ({ x: d.x, z: d.z + 0.82, rot: Math.PI });

const DESK_STAFF: [string, Palette][] = [
  ['SK_Chr_Business_Male_04', '01'], ['SK_Chr_Developer_Female_02', '01'], ['SK_Chr_Business_Male_03', '03'],
  ['SK_Chr_Business_Female_03', '01'], ['SK_Chr_Business_Female_04', '02'], ['SK_Chr_Business_Male_01', '04'],
  ['SK_Chr_Developer_Male_02', '03'], ['SK_Chr_Business_Female_01', '04'], ['SK_Chr_Boss_Male_01', '02'],
];
// My Office: the spare desks in the team rooms stay empty (only the project's agents work there)
const atDesks: Npc[] = STAFF_DESKS.slice(0, 0)
  .filter((_, i) => i % 4 !== 3) // the 4th, 8th… cubicles are empty (see Workspace)
  .map((d, i) => ({ kind: 'still', model: DESK_STAFF[i % DESK_STAFF.length][0], palette: DESK_STAFF[i % DESK_STAFF.length][1], at: seat(d), mode: 'type', wear: ([['Identity'], ['Pens'], [], ['Identity', 'Pens']] as Wearable[][])[i % 4] }));

/** Cyber Security analysts: front row and the back row's west console (the back middle one is free, the east one's owner walks about). */
const SOC_STAFF: [number, string, Palette][] = [
  [0, 'SK_Chr_Developer_Female_02', '02'], [1, 'SK_Chr_Business_Male_03', '04'], [2, 'SK_Chr_Developer_Male_02', '03'], [3, 'SK_Chr_Business_Female_04', '03'],
];
// No wearables here: each one is a draw call of its own (the headsets lie on the desks instead).
// My Office: no Cyber Security room, so no analysts at its consoles.
const atSoc: Npc[] = SOC_DESKS.length ? SOC_STAFF.map(([desk, model, palette]) => ({ kind: 'still', model, palette, at: seat(SOC_DESKS[desk]), mode: 'type' })) : [];

// My Office: besides the agents, only people with a job here: the cleaners. (Everyone who only
// stood around — reception, kitchen, lounge, game room, studio, restroom visitors — is gone.)
const STAFF: Npc[] = [
  ...atDesks,
  ...atSoc,
  // the cleaner (with the mop) cleans the rooms one by one: scene/Cleaner.tsx
  {
    kind: 'walk', model: 'SK_Chr_Cleaner_Male_01', stops: [
      { at: { x: -18.0, z: 2.0, rot: -Math.PI / 2 }, wait: 7, gesture: 'drink' },
      { at: { x: 16.5, z: 11.9, rot: Math.PI }, wait: 5 },
      { at: { x: -3.0, z: 4.6, rot: 0 }, wait: 4, talking: true },
    ],
  },
];

const angleLerp = (a: number, b: number, k: number) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

function StillNpc({ npc }: { npc: Still }) {
  const pose = useRef<Pose>({ mode: npc.mode, talking: !!npc.talking, gesture: npc.gesture ?? null });
  useEffect(() => { const me = { x: npc.at.x, z: npc.at.z }; bodies.add(me); return () => { bodies.delete(me); }; }, [npc]);
  return (
    <group position={[npc.at.x, 0, npc.at.z]} rotation={[0, npc.at.rot, 0]} onClick={focusOn(npc.at.x, npc.at.z)} {...hover}>
      <SyntyAvatar model={npc.model} palette={npc.palette} pose={pose} wear={npc.wear} />
      <HitBox />
      {npc.label && <NameTag text={npc.label} />}
    </group>
  );
}

function WalkingNpc({ npc }: { npc: Walker }) {
  const group = useRef<THREE.Group>(null!);
  const pose = useRef<Pose>({ mode: 'stand', talking: false, gesture: null });
  const st = useRef({ x: npc.stops[0].at.x, z: npc.stops[0].at.z, rot: npc.stops[0].at.rot, leg: 0, path: [] as P[], wait: npc.stops[0].wait });
  useEffect(() => {
    group.current.position.set(st.current.x, 0, st.current.z);
    const me = st.current;
    walkers.add(me);
    bodies.add(me);
    return () => { walkers.delete(me); bodies.delete(me); };
  }, []);
  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    const s = st.current;
    if (s.wait > 0) {
      s.wait -= dt;
      const stop = npc.stops[s.leg];
      s.rot = angleLerp(s.rot, stop.at.rot, 1 - Math.exp(-dt * 6));
      pose.current = { mode: 'stand', talking: !!stop.talking, gesture: stop.gesture ?? null };
      if (s.wait <= 0) {
        s.leg = (s.leg + 1) % npc.stops.length;
        s.path = findPath({ x: s.x, z: s.z }, npc.stops[s.leg].at);
      }
    } else if (s.path.length) {
      const next = s.path[0];
      const dx = next.x - s.x, dz = next.z - s.z, dist = Math.hypot(dx, dz), step = 1.25 * dt;
      const last = s.path.length === 1;
      if (dist <= step || (!last && dist < CORNER)) {
        if (last) { s.x = next.x; s.z = next.z; }
        s.path.shift();
        if (!s.path.length) s.wait = npc.stops[s.leg].wait;
      } else {
        // My Office: step round anyone in the way, never through a wall
        const n = stepAround(s, next.x, next.z, step);
        if (n.blocked) s.path = findPath({ x: s.x, z: s.z }, npc.stops[s.leg].at);
        else {
          const mx = n.x - s.x, mz = n.z - s.z;
          s.x = n.x; s.z = n.z;
          if (Math.abs(mx) + Math.abs(mz) > 1e-5) s.rot = angleLerp(s.rot, Math.atan2(mx, mz), 1 - Math.exp(-dt * 10));
        }
      }
      pose.current = { mode: 'walk', talking: false, gesture: null };
    } else {
      s.wait = npc.stops[s.leg].wait;
    }
    group.current.position.set(s.x, 0, s.z);
    group.current.rotation.y = s.rot;
  });
  const click = (e: ThreeEvent<MouseEvent>) => { e.stopPropagation(); useOffice.getState().focusAt(st.current.x, st.current.z); };
  return (
    <group ref={group} onClick={click} {...hover}>
      <SyntyAvatar model={npc.model} palette={npc.palette} pose={pose} wear={npc.wear} />
      <HitBox />
    </group>
  );
}

// My Office: the server room and the Cyber Security wing are gone (the wing holds the project rooms now),
// so nobody stands or walks there.
const gone = (x: number, z: number) => (x > 20 && z < -5) || (x > 5 && x < 10 && z < -5);
const SHOWN = STAFF.filter((n) => (n.kind === 'still' ? !gone(n.at.x, n.at.z) : !n.stops.some((st) => gone(st.at.x, st.at.z))));

export function Npcs() {
  return (
    <>
      {SHOWN.map((n, i) => (n.kind === 'still' ? <StillNpc key={i} npc={n} /> : <WalkingNpc key={i} npc={n} />))}
      <Cleaner />
    </>
  );
}
