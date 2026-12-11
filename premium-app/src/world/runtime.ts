// Per-frame shared state between 3D components (kept out of React state on purpose).
import type { AgentId } from '../core/types';
import { PLAYER_SPAWN, deskSeat } from './layout';
import { AGENT_IDS } from '../core/types';
import { insideSolid, segmentHitsBox, WALL_BOXES } from './nav';

export interface Body { x: number; z: number; rot: number; }

export const agentBodies = Object.fromEntries(AGENT_IDS.map((id) => {
  const s = deskSeat(id);
  return [id, { x: s.x, z: s.z, rot: s.rot }];
})) as Record<AgentId, Body>;

export const player = {
  x: PLAYER_SPAWN.x,
  y: 0,
  z: PLAYER_SPAWN.z,
  vy: 0,
  yaw: PLAYER_SPAWN.rot,
  pitch: -0.12,
  facing: PLAYER_SPAWN.rot,
  moving: false,
  running: false,
  /** Where the player is sitting, if anywhere. */
  seat: null as null | { x: number; z: number; rot: number },
};

/** Staff who walk around (agents are in agentBodies); doors open for them. */
export const walkers = new Set<{ x: number; z: number; rot: number }>();

// ------------------------------------------------------------------ My Office: nobody walks through anybody
/** Everyone who takes up floor space: agents, walking staff, staff standing or sitting still. */
export const bodies = new Set<{ x: number; z: number }>();
const PERSONAL = 0.6;   // two people's centers stay at least this far apart
const LOOK_AHEAD = 1.1; // how far ahead a walker notices someone in the way

/**
 * One walking step for `me` from (me.x, me.z) toward (tx, tz): someone in the way → step round them on the
 * right (two people meeting head-on both keep right and pass); then push off anyone closer than PERSONAL,
 * and never into a wall. Returns the new position (the caller moves there); `blocked` means even the plain
 * step toward the waypoint would cross a wall (pushed aside next to a door frame): the caller finds a new path.
 */
export function stepAround(me: { x: number; z: number }, tx: number, tz: number, step: number): { x: number; z: number; blocked?: boolean } {
  const dx = tx - me.x, dz = tz - me.z, dist = Math.hypot(dx, dz);
  if (dist < 1e-6) return { x: me.x, z: me.z };
  const fx = dx / dist, fz = dz / dist;
  const rx = -fz, rz = fx; // the walker's right
  let side = 0, slow = 1;
  for (const o of bodies) {
    if (o === me) continue;
    const ox = o.x - me.x, oz = o.z - me.z;
    const ahead = ox * fx + oz * fz, lateral = ox * rx + oz * rz;
    // someone in the corridor ahead (and not past our goal): sidestep to the right, slow down if very close
    if (ahead > 0 && ahead < Math.min(LOOK_AHEAD, dist + 0.3) && Math.abs(lateral) < PERSONAL) {
      side += (lateral > 0.05 ? -1 : 1) * (1 - ahead / LOOK_AHEAD);
      slow = Math.min(slow, Math.max(0.35, (ahead - 0.25) / (PERSONAL - 0.25)));
    }
  }
  const s = step * Math.min(1, slow);
  let x = me.x + (fx + rx * side * 0.9) * s;
  let z = me.z + (fz + rz * side * 0.9) * s;
  for (const o of bodies) {
    if (o === me) continue;
    const ox = x - o.x, oz = z - o.z, d = Math.hypot(ox, oz);
    if (d < PERSONAL && d > 1e-4) { x += (ox / d) * (PERSONAL - d) * 0.5; z += (oz / d) * (PERSONAL - d) * 0.5; }
  }
  // never through a wall or into furniture: if dodging would do either, take the plain step along the path instead
  if (segmentHitsBox(me, { x, z }, WALL_BOXES) < 1 || (insideSolid(x, z) && !insideSolid(me.x, me.z))) {
    const px = me.x + fx * s, pz = me.z + fz * s;
    if (segmentHitsBox(me, { x: px, z: pz }, WALL_BOXES) < 1) return { x: me.x, z: me.z, blocked: true };
    return { x: px, z: pz };
  }
  return { x, z };
}
/** The camera during a recorded shot, so doors open as it flies through them. */
export const shotCamera = { active: false, x: 0, z: 0, rot: 0 };

export const keys = new Set<string>();
export const look = { locked: false };
/** What the player would interact with by pressing E. */
export const nearby: { kind: 'agent' | 'object' | null; id: string | null } = { kind: null, id: null };
