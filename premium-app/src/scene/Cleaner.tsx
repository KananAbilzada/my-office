// My Office: the cleaner. She goes through the rooms one after another (team rooms first, then the shared
// rooms), and in each room mops the floor at a few spots before moving on to the next room; then starts again.
import { useEffect, useRef, useState } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { SyntyAvatar, type AvatarControl } from './SyntyAvatar';
import type { Pose } from './Avatar';
import { HitBox, NameTag, hover } from './Npcs';
import { findPath, CORNER, type P } from '../world/nav';
import { cleaningRound, type Stop } from '../world/cleaning';
import { walkers, bodies, stepAround } from '../world/runtime';
import { useOffice } from '../store/useOffice';

const WALK = 1.25;   // m/s
const MOP = 7;       // seconds mopping at one spot

const angleLerp = (a: number, b: number, k: number) => {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
};

export function Cleaner() {
  const stops = useRef<Stop[]>(cleaningRound());
  const group = useRef<THREE.Group>(null!);
  const pose = useRef<Pose>({ mode: 'stand', talking: false, gesture: null });
  const first = stops.current[0]?.at ?? { x: 5.6, z: -3.7 };
  const st = useRef({ x: first.x, z: first.z, rot: 0, i: 0, path: [] as P[], mop: MOP, t: 0, facing: 0 });
  const [where, setWhere] = useState<string | null>(stops.current[0]?.name ?? null);

  useEffect(() => {
    const me = st.current;
    group.current.position.set(me.x, 0, me.z);
    walkers.add(me); // doors open for her
    bodies.add(me);
    return () => { walkers.delete(me); bodies.delete(me); };
  }, []);

  useFrame((_, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    const s = st.current;
    const list = stops.current;
    if (!list.length) return;
    if (s.mop > 0) {
      // mopping: stand still, sweep side to side, turn a little now and then to reach a new patch of floor
      s.mop -= dt;
      s.t += dt;
      if (Math.floor(s.t / 2.4) !== Math.floor((s.t - dt) / 2.4)) s.facing += 1.3;
      s.rot = angleLerp(s.rot, s.facing, 1 - Math.exp(-dt * 3));
      pose.current = { mode: 'stand', talking: false, gesture: null };
      if (s.mop <= 0) {
        s.i = (s.i + 1) % list.length;
        s.path = findPath({ x: s.x, z: s.z }, list[s.i].at);
        setWhere(null);
      }
    } else if (s.path.length) {
      const next = s.path[0];
      const dx = next.x - s.x, dz = next.z - s.z, dist = Math.hypot(dx, dz), step = WALK * dt;
      const last = s.path.length === 1;
      if (dist <= step || (!last && dist < CORNER)) {
        if (last) { s.x = next.x; s.z = next.z; }
        s.path.shift();
      } else {
        const n = stepAround(s, next.x, next.z, step);
        if (n.blocked) s.path = findPath({ x: s.x, z: s.z }, list[s.i].at);
        else {
          const mx = n.x - s.x, mz = n.z - s.z;
          s.x = n.x; s.z = n.z;
          if (Math.abs(mx) + Math.abs(mz) > 1e-5) s.rot = angleLerp(s.rot, Math.atan2(mx, mz), 1 - Math.exp(-dt * 10));
        }
      }
      pose.current = { mode: 'walk', talking: false, gesture: null };
    } else {
      // arrived at the spot: start mopping
      s.mop = MOP;
      s.t = 0;
      s.facing = s.rot;
      setWhere(list[s.i].name);
    }
    group.current.position.set(s.x, 0, s.z);
    group.current.rotation.y = s.rot;
  });

  /** The mop stroke on top of the standing pose: bent forward, both hands on the handle, swinging side to side. */
  const mopping = (c: AvatarControl) => {
    const s = st.current;
    if (s.mop <= 0) return;
    const sw = Math.sin(s.t * 3.2);
    c.set('spine1', 0.22, sw * 0.12);
    c.set('spine2', 0.1, sw * 0.22);
    c.set('neck', 0.25);
    c.set('armR', -0.75 + sw * 0.12, 0, 0.95);
    c.set('foreR', 0, 0.55);
    c.set('armL', -0.95 - sw * 0.12, 0, -0.85);
    c.set('foreL', 0, -0.75);
  };

  const click = () => useOffice.getState().focusAt(st.current.x, st.current.z);
  return (
    <group ref={group} onClick={(e) => { e.stopPropagation(); click(); }} {...hover}>
      <SyntyAvatar model="SK_Chr_Cleaner_Female_01" pose={pose} wear={['Mop']} after={mopping} />
      <HitBox />
      {where && <NameTag text={`🧹 ${where}`} />}
    </group>
  );
}
