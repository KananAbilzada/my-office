// My Office: the team rooms. The Workspace is the whole east side of the building (x 2.5..20, z -15..15):
// the old open-plan hall plus the old game room and the corridor's east end. It is split into the rooms
// listed in office.json ("rooms"), one under the other: the first (the big one) opens on the corridor's
// end, the other two on the lounge. A room belongs to the project whose project.json "room" has the same
// name; a room with no project yet gets empty desks.
// More than three rooms: the building grows to the east, one more column of the same three slots (17.5 m wide) for
// every three rooms, filled from the top. A room there has a door in its west wall, into the room beside it.
//
//   z=-15  ┌─────────────────────────────────┐
//          │                                 │
//          │           Project A             │
//  corridor│                                 │
//  end door│                                 │
//   z=-2.5 ├──────────────glass──────────────┤
//   (lounge│              Project B          │
//    door) │                                 │
//   z=7.5  ├──────────────glass──────────────┤
//   (lounge│           Project C             │
//    door) │                                 │
//   z=15   └─────────────────────────────────┘
//        x=2.5                             x=20
import { office, isLead, teamRoomNames, type OfficePerson } from './config';

export const PIECE = 2.5;

export const HALL = { minX: 2.5, maxX: 20, minZ: -15, maxZ: 15 };
const SPLIT_Z = -2.5; // under the first room (the corridor's line; the lounge has a glass door just south of it)
const MID_Z = 7.5;    // between the second and the third room (the lounge has a glass door here)
const COL = 2.5;
const LEAD_CLEAR = 3.6; // the team's desks keep at least this far (x) from the team lead's desk

/** slot: 0 top, 1 middle, 2 bottom; dx: how far east of the hall the room's column is (0 for the first three rooms). */
export interface TeamRoom { id: string; name: string; project: string | null; minX: number; maxX: number; minZ: number; maxZ: number; slot: number; dx: number }
/** rot: the desk is turned like the Workstation group (π/2: its person sits east of it facing west; -π/2: west, facing east).
 *  lead: the team lead's desk, with the room's flip-chart board behind them. */
export interface TeamDesk { key: string | null; x: number; z: number; room: string; rot?: number; lead?: boolean }
/** A straight inner wall (same shape as layout.ts WallRun; pieces are wall piece kinds). */
export interface TeamWall { a: [number, number]; b: [number, number]; face: '+x' | '-x' | '+z' | '-z'; pieces: string[] }

type Rect = { minX: number; maxX: number; minZ: number; maxZ: number };
function rects(n: number): Rect[] {
  const { minX, maxX, minZ, maxZ } = HALL;
  if (n <= 1) return [HALL];
  if (n === 2) return [{ minX, maxX, minZ, maxZ: SPLIT_Z }, { minX, maxX, minZ: SPLIT_Z, maxZ }];
  return [{ minX, maxX, minZ, maxZ: SPLIT_Z }, { minX, maxX, minZ: SPLIT_Z, maxZ: MID_Z }, { minX, maxX, minZ: MID_Z, maxZ }];
}
const PER_COLUMN = 3;
const COLUMN_W = HALL.maxX - HALL.minX;
const SLOT_END = [SPLIT_Z, MID_Z, HALL.maxZ]; // the south side of a column with 1, 2 or 3 rooms
/** The columns added east of the hall for the 4th room and on: how many rooms each holds and where it ends. */
export interface EastColumn { minX: number; maxX: number; maxZ: number; rooms: number }
const eastColumns = (n: number): EastColumn[] => Array.from({ length: Math.max(0, Math.ceil(n / PER_COLUMN) - 1) }, (_, i) => {
  const rooms = Math.min(PER_COLUMN, n - (i + 1) * PER_COLUMN), minX = HALL.maxX + i * COLUMN_W;
  return { minX, maxX: minX + COLUMN_W, maxZ: SLOT_END[rooms - 1], rooms };
});
/** Every room's slot: the first three share the hall, the rest fill the east columns. */
function places(n: number): (Rect & { slot: number; dx: number })[] {
  if (n <= PER_COLUMN) return rects(n).map((r, slot) => ({ ...r, slot, dx: 0 }));
  return Array.from({ length: n }, (_, i) => {
    const slot = i % PER_COLUMN, dx = Math.floor(i / PER_COLUMN) * COLUMN_W, r = rects(PER_COLUMN)[slot];
    return { ...r, minX: r.minX + dx, maxX: r.maxX + dx, slot, dx };
  });
}
const slots = (a: number, b: number) => Math.round(Math.abs(b - a) / PIECE);

function build() {
  const names = teamRoomNames();
  if (!names.length) names.push('Workspace');
  const rooms: TeamRoom[] = [];
  const desks: TeamDesk[] = [];
  places(names.length).forEach((r, i) => {
    const name = names[i];
    const proj = office().projects.find((p) => p.room.toLowerCase() === name.toLowerCase()) ?? null;
    const room: TeamRoom = { id: `team-${i}`, name, project: proj?.id ?? null, ...r };
    rooms.push(room);
    const team: OfficePerson[] = proj ? office().people.filter((p) => p.project === proj.id && !isLead(p)) : [];
    const w = r.maxX - r.minX, d = r.maxZ - r.minZ;
    // project.json "teamLead": the lead sits alone by the east wall in front of the flip-chart board, back to the
    // board, facing west. The rest sit in a line along the south side, backs to the room's whiteboard (on the
    // glass wall, see TeamRooms in Office.tsx), facing north (desks unturned); more people: further lines north
    const tl = team.find((p) => p.teamLead);
    if (tl) {
      const leadX = r.maxX - 3.4, cz = r.minZ + d / 2;
      desks.push({ key: tl.key, x: leadX, z: cz, room: room.id, rot: Math.PI / 2, lead: true });
      const rest = team.filter((p) => p !== tl);
      const byRow = new Map<number, OfficePerson[]>();
      if (rest.some((p) => p.row)) for (const p of rest) byRow.set(p.row ?? 1, [...(byRow.get(p.row ?? 1) ?? []), p]);
      else rest.forEach((p, k) => byRow.set(Math.floor(k / 4), [...(byRow.get(Math.floor(k / 4)) ?? []), p]));
      // row 1 = the line right in front of the whiteboard, centered on it (the room's middle)
      const rowList = [...byRow.keys()].sort((a, b) => a - b).map((k) => byRow.get(k)!);
      const mx = r.minX + w / 2;
      // nobody sits right by the lead: a row that would reach the lead's desk slides west (off the room's middle),
      // and if it still does not fit between the west wall and the lead, its desks close up a little
      const lo = r.minX + 2.2, hi = leadX - LEAD_CLEAR;
      rowList.forEach((row, k) => {
        const z = r.maxZ - 3.5 - k * 3.4; // chair 0.82 m south of the desk, a roomy aisle between it and the whiteboard
        let gap = Math.min(2.8, Math.max(COL, (w - 6) / row.length));
        if (row.length > 1 && (row.length - 1) * gap > hi - lo) gap = Math.max(2, (hi - lo) / (row.length - 1));
        const span = (row.length - 1) * gap;
        const x0 = Math.max(lo, Math.min(mx - span / 2, hi - span));
        row.forEach((p, j) => desks.push({ key: p.key, x: x0 + j * gap, z, room: room.id }));
      });
      return;
    }
    // project.json "row" set: the people sit in those rows (row 1 at the front, toward the north wall), each row
    // centered, in project.json order, e.g. iOS · Android · Backend in row 1 and the team lead alone in row 2
    if (team.some((p) => p.row)) {
      const byRow = new Map<number, OfficePerson[]>();
      for (const p of team) byRow.set(p.row ?? 1, [...(byRow.get(p.row ?? 1) ?? []), p]);
      const rowList = [...byRow.keys()].sort((a, b) => a - b).map((k) => byRow.get(k)!);
      const zs = rowList.length === 1 ? [r.minZ + d * 0.45] : rowList.map((_, k) => r.minZ + d * (0.3 + (0.38 * k) / (rowList.length - 1)));
      const widest = Math.max(...rowList.map((row) => row.length));
      const gap = Math.min(4, Math.max(COL, w / (widest + 1)));
      rowList.forEach((row, k) => {
        const x0 = r.minX + (w - row.length * gap) / 2 + gap / 2;
        row.forEach((p, j) => desks.push({ key: p.key, x: x0 + j * gap, z: zs[k], room: room.id }));
      });
      return;
    }
    // one desk per agent (a room with no agents yet gets one empty desk), in up to two rows,
    // leaving a walkway along the walls; the person sits on the +z side facing -z
    const n = Math.max(1, team.length);
    const maxCols = Math.max(1, Math.floor(w / COL) - 1);
    const cols = Math.min(maxCols, n <= 2 ? n : Math.ceil(n / 2));
    const nRows = Math.ceil(n / cols);
    const rows = nRows === 1 ? [r.minZ + d * 0.45] : Array.from({ length: nRows }, (_, k) => r.minZ + d * (0.3 + (0.38 * k) / (nRows - 1)));
    const gap = Math.min(4, Math.max(COL, w / (cols + 1))); // a wide room spreads its desks out a little
    for (let k = 0; k < n; k++) {
      const inRow = Math.min(cols, n - Math.floor(k / cols) * cols); // a short last row is centered too
      const x0 = r.minX + (w - inRow * gap) / 2 + gap / 2;
      desks.push({ key: team[k]?.key ?? null, x: x0 + (k % cols) * gap, z: rows[Math.floor(k / cols)], room: room.id });
    }
  });
  // inner walls: glass between the rooms (each room has its own door: corridor end or lounge)
  const walls: TeamWall[] = [];
  const across = (r: { minX: number; maxX: number }, z: number) => walls.push({ a: [r.minX, z], b: [r.maxX, z], face: '+z', pieces: Array(slots(r.minX, r.maxX)).fill('glass') });
  if (names.length >= 2) across(HALL, SPLIT_Z);
  if (names.length >= 3) across(HALL, MID_Z);
  const east = eastColumns(names.length);
  for (const c of east) {
    if (c.rooms >= 2) across(c, SPLIT_Z);
    if (c.rooms >= 3) across(c, MID_Z);
  }
  return { rooms, desks, walls, east, ...furnish(rooms, desks) };
}

/** Floor furniture people walk around: [model, x, z, rotY, w, d] (w × d = world footprint), like layout.ts FLOOR_DECOR. */
export type DecorItem = [string, number, number, number, number, number];
/** Things nobody bumps into (rugs, things on the walls): [model, x, y, z, rotY]. */
export type FlatItem = [string, number, number, number, number];
const E = -Math.PI / 2, W_ = Math.PI / 2, S = Math.PI; // faces -x (east wall), +x (west wall), -z (south wall)

/**
 * Furniture for the three room slots (top: the big room on the corridor's end; middle and bottom: doors on the
 * lounge at x = 2.5). Placed by the slot's own walls, clear of the doors; anything that would stand on a desk,
 * its chair or the walkway behind it is left out, so another seating plan never gets blocked.
 */
function furnish(rooms: TeamRoom[], desks: TeamDesk[]) {
  const decor: DecorItem[] = [];
  const flat: FlatItem[] = [];
  // the desk, its chair and the walkway behind it (a turned desk has them on the -z side)
  const zone = (d: TeamDesk) => {
    const r = d.rot ?? 0, c = Math.cos(r), s = Math.sin(r);
    const pts = [[-1.35, -0.75], [1.35, -0.75], [-1.35, 1.75], [1.35, 1.75]].map(([lx, lz]) => [d.x + lx * c + lz * s, d.z - lx * s + lz * c]);
    return { minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minZ: Math.min(...pts.map((p) => p[1])), maxZ: Math.max(...pts.map((p) => p[1])) };
  };
  rooms.forEach((r) => {
    const { slot, dx } = r; // the places below are the hall's; a room in an east column is the same, dx further east
    const mine = desks.filter((d) => d.room === r.id).map(zone);
    const free = (x: number, z: number, w: number, dd: number) =>
      !mine.some((b) => x + dx + w / 2 > b.minX && x + dx - w / 2 < b.maxX && z + dd / 2 > b.minZ && z - dd / 2 < b.maxZ);
    const put = (m: string, x: number, z: number, rot: number, w: number, dd: number) => { if (free(x, z, w, dd)) decor.push([m, x + dx, z, rot, w, dd]); };
    const lay = (m: string, x: number, y: number, z: number, rot: number) => flat.push([m, x + dx, y, z, rot]);
    // the team lead's flip-chart board stands behind them by the east wall, facing the team (clear of the aisle behind the chair)
    const lead = desks.find((d) => d.room === r.id && d.lead);
    if (lead) decor.push(['Presentation_Chart_01', r.maxX - 0.75, lead.z, -Math.PI / 2, 0.8, 0.8]);
    if (slot === 0) {
      // west wall (solid behind the Boss's office): photocopier, bookcase, two filing cabinets, a cork board, a clock
      put('Photocopier_01', 3.0, -13.6, W_, 0.65, 1.45);
      put('Shelf_02', 2.8, -11.0, W_, 0.5, 2.25);
      put('Cabinets_01', 2.8, -8.75, W_, 0.58, 0.5);
      put('Cabinets_01', 2.8, -8.2, W_, 0.58, 0.5);
      lay('Clock_01', 2.62, 2.35, -11.0, W_);
      if (!dx) lay('CorkBoard_01', 2.62, 0.95, -6.3, W_); // an east column's room has its door here
      put('Fan_Pedistal_01', 5.6, -14.3, 0.4, 0.7, 0.7);
      // east wall: the backend's server racks on the solid piece, a water cooler by the door-side plant
      put('Server_Cabinet_01_Full', 19.5, -12.0, E, 1.0, 0.95);
      put('Server_Cabinet_02_Full', 19.5, -11.0, E, 1.0, 0.95);
      put('WaterCooler_01', 19.65, -4.35, E, 0.55, 0.55);
      // stand-up corner: round table and three chairs on a rug (with a team lead the team's line runs along the
      // south side where it stood, so it moves to the north side, west of the lead's desk)
      const [tx, tz] = lead ? [12.4, -11.6] : [16.4, -6.1];
      lay('Rug_01', tx, 0, tz, W_);
      put('Table_Round_02', tx, tz, 0, 1.3, 1.3);
      put('Chair_08', tx - 1.15, tz, W_, 0.72, 0.72);
      put('Chair_08', tx + 1.15, tz, E, 0.72, 0.72);
      put('Chair_08', tx, tz + 1.15, S, 0.72, 0.72);
      if (!lead) put('Presentation_Chart_01', 18.7, -7.7, -2.2, 1.0, 1.0);
      // a rug under the desks' row
      lay('Rug_05', 11.25, 0.01, lead ? -5.8 : -6.2, 0);
      // low sideboards and plants under the north windows, behind the front row
      put('Shelf_06', 7.25, -14.62, 0, 1.45, 0.45);
      put('Shelf_06', 15.25, -14.62, 0, 1.45, 0.45);
      put('Plant_10', 9.3, -14.5, 0.7, 0.5, 0.5);
      put('Plant_10', 13.2, -14.5, -0.5, 0.5, 0.5);
      // a bean-bag corner by the west wall, under the cork board (the corridor door's path stays open)
      if (!dx) {
        put('Chair_BeanBag_02', 3.4, -7.1, 1.2, 0.85, 0.85);
        put('Chair_BeanBag_04', 4.6, -6.3, 2.2, 0.85, 0.85);
      }
    } else if (slot === 1) {
      // sofa corner by the east windows, the fish tank on the solid piece
      lay('Rug_03', 18.3, 0.01, 1.25, 0);
      put('Couch_02', 19.45, 1.25, E, 0.95, 1.95);
      put('CoffeeTable_02', 18.2, 1.25, W_, 0.72, 0.98);
      put('Chair_BeanBag_01', 16.9, 0.3, 0.6, 0.85, 0.85);
      put('Chair_BeanBag_03', 16.9, 2.3, -0.4, 0.85, 0.85);
      put('Fishtank_01', 19.62, 3.85, E, 0.68, 1.3);
      // against the glass toward the top room (the camera sees them): a mini fridge clear of the lounge door, two bookcases
      put('MiniFridge_01', 5.2, -2.1, 0, 0.8, 0.7);
      put('Shelf_05', 7.6, -2.05, 0, 1.4, 0.46);
      put('Shelf_04', 15.2, -2.0, 0, 1.12, 0.68);
      put('SwissBall_01', 13.4, 3.9, 0, 0.7, 0.7);
      // a small client table on the west side
      put('Table_Round_01', 6.5, 4.7, 0, 1.2, 1.2);
      put('Chair_08', 5.4, 4.7, W_, 0.72, 0.72);
      put('Chair_08', 7.6, 4.7, E, 0.72, 0.72);
      put('Plant_07', 15.4, 6.5, 0, 2.45, 1.45);
      // a big rug under the desks
      lay('Rug_01', 11.25, 0.01, 2.4, 0);
    } else {
      // a room still waiting for its team: boxes and a cart by the windows, cabinets on the solid piece, a sofa
      put('CardboardBox_Stack_01', 17.4, 14.0, 0.3, 1.05, 1.05);
      put('CardboardBox_Stack_01', 16.2, 14.2, -0.2, 1.05, 1.05);
      put('Cart_02', 14.9, 13.9, 0.5, 0.7, 1.1);
      put('Cabinets_03', 19.7, 10.75, E, 0.58, 0.5);
      put('Cabinets_03', 19.7, 11.3, E, 0.58, 0.5);
      lay('Rug_05', 6.5, 0.01, 12.9, 0);
      put('Plant_12', 15.0, 8.3, 0.4, 0.8, 0.8);
      put('Couch_04', 6.5, 14.3, S, 1.85, 0.95);
      put('CoffeeTable_01', 6.5, 13.0, 0, 1.05, 0.72);
    }
  });
  return { decor, flat };
}

export const TEAM = build();
/** The columns east of the hall (none with three rooms or fewer). */
export const EAST = TEAM.east;
/** The building's east end. */
export const EAST_END = EAST.length ? EAST[EAST.length - 1].maxX : HALL.maxX;
/** Where the outer east wall stands at this z (a column with one or two rooms leaves the wall behind it outside). */
export const outerEast = (z: number) => EAST.reduce((x, c) => (z < c.maxZ ? c.maxX : x), HALL.maxX);
