// My Office: the cleaner's round (scene/Cleaner.tsx): which rooms, in which order, and where in each room she mops.
import { ROOMS, roomAt, CUBICLE_DESKS, CUBICLE, OBSTACLES, deskLocal, LEAD_DESK, MEETING_SEATS, GUEST_SEATS, COFFEE_SPOTS } from './layout';
import { isWalkable, findPath, type P } from './nav';
import { TEAM } from '../myoffice/wing';

/** Room names as the office shows them (team rooms keep their own names). */
const NAMES: Record<string, string> = {
  meeting: 'İclas otağı', manager: 'Rəhbər', corridor: 'Dəhliz', kitchen: 'Mətbəx',
  'wc-women': 'WC', 'wc-men': 'WC', lounge: 'İstirahət otağı',
};
/** The round: the team rooms in their order, then the shared rooms along the way back. */
const ORDER = [...TEAM.rooms.map((r) => r.id), 'lounge', 'wc-men', 'wc-women', 'kitchen', 'corridor', 'meeting', 'manager'];

export interface Stop { room: string; name: string; at: P }

const CLEAR = 0.55;  // she mops with room to swing the mop: this far from any furniture or wall
const SEAT_GAP = 1.1; // …and this far from where anybody sits

/** Where people sit: chairs at every cubicle, the Rəhbər, the meeting table, the coffee bar. */
const SEATS: P[] = [
  ...CUBICLE_DESKS.map((d) => deskLocal(d, d.rot, 0, 0.82)),
  { x: LEAD_DESK.x, z: LEAD_DESK.z - 0.82 }, ...MEETING_SEATS, ...GUEST_SEATS, ...COFFEE_SPOTS,
];

/** Inside a cubicle (between its partitions, or in the chair space in front of its desk)? */
const inCubicle = (p: P) => CUBICLE_DESKS.some((d) => {
  const dx = p.x - d.x, dz = p.z - d.z;
  const lx = dx * Math.cos(d.rot) - dz * Math.sin(d.rot), lz = dx * Math.sin(d.rot) + dz * Math.cos(d.rot);
  return Math.abs(lx) < CUBICLE.w / 2 + 0.35 && lz > CUBICLE.back - 0.4 && lz < 1.7;
});

const clearance = (p: P) => {
  let m = Infinity;
  for (const b of OBSTACLES) m = Math.min(m, Math.hypot(Math.max(b.minX - p.x, 0, p.x - b.maxX), Math.max(b.minZ - p.z, 0, p.z - b.maxZ)));
  return m;
};

/** A good place to mop: open floor of this room, not in anyone's cubicle or chair, with room around it. */
const goodSpot = (p: P, room: string, clear: number) =>
  isWalkable(p) && roomAt(p.x, p.z)?.id === room && !inCubicle(p) && clearance(p) >= clear && SEATS.every((s) => Math.hypot(s.x - p.x, s.z - p.z) >= SEAT_GAP);

/** The good spot nearest to `want` (searched outward on a 0.25 m grid); a smaller room may have none. */
function spotNear(want: P, room: string, taken: P[], clear = CLEAR): P | null {
  for (let rad = 0; rad <= 24; rad++) {
    let best: P | null = null, bd = Infinity;
    for (let i = -rad; i <= rad; i++) for (let j = -rad; j <= rad; j++) {
      if (Math.max(Math.abs(i), Math.abs(j)) !== rad) continue;
      const p = { x: Math.round((want.x + i * 0.25) * 8) / 8, z: Math.round((want.z + j * 0.25) * 8) / 8 };
      if (!goodSpot(p, room, clear) || taken.some((t) => Math.hypot(t.x - p.x, t.z - p.z) < 1.5)) continue;
      const d = Math.hypot(p.x - want.x, p.z - want.z);
      if (d < bd) { bd = d; best = p; }
    }
    if (best) return best;
  }
  return null;
}

/** A few spots spread over each room (more in a big room), each on open floor inside that room that she can walk to. */
export function cleaningRound(): Stop[] {
  const out: Stop[] = [];
  for (const id of ORDER) {
    const r = ROOMS.find((x) => x.id === id);
    if (!r) continue;
    const area = (r.maxX - r.minX) * (r.maxZ - r.minZ);
    const at: [number, number][] = area < 20 ? [[0.5, 0.5]] : area < 90 ? [[0.3, 0.4], [0.7, 0.6]] : [[0.25, 0.35], [0.75, 0.45], [0.45, 0.75]];
    const taken: P[] = [];
    // a cramped room (a WC) may have no spot with full room to swing: then one spot with a little less
    const tries: [number, number, number][] = [...at.map(([fx, fz]) => [fx, fz, CLEAR] as [number, number, number]), [0.5, 0.5, 0.38]];
    for (const [fx, fz, clear] of tries) {
      if (clear < CLEAR && taken.length) break;
      const p = spotNear({ x: r.minX + (r.maxX - r.minX) * fx, z: r.minZ + (r.maxZ - r.minZ) * fz }, r.id, taken, clear);
      if (!p) continue;
      // reachable: the path really ends on the spot (not stopped short at a wall)
      const path = findPath(out.length ? out[out.length - 1].at : p, p);
      const end = path[path.length - 1];
      if (Math.hypot(end.x - p.x, end.z - p.z) > 0.3) continue;
      taken.push(p);
      out.push({ room: r.id, name: NAMES[r.id] ?? r.name, at: p });
    }
  }
  return out;
}
