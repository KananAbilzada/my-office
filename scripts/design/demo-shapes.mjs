#!/usr/bin/env node
// The shapes of the "demo" design: every piece of furniture and building as a few plain boxes, designed here by hand.
// Writes designs/demo/prop-sizes.json, which premium-app/src/scene/blockProps.tsx draws.
//
//   node scripts/design/demo-shapes.mjs
//
// Nothing is measured from a model pack. Sizes are everyday ones (a chair seat at 46 cm, a fridge 1.8 m tall), and
// what has to fit the office plan follows premium-app/src/world/layout.ts and the scene files: wall pieces are 2.5 m
// wide (large ones 5 m) and 3 m high, desks 0.75 m high, the kitchen counter 0.95 m, shelves as in Furniture.tsx.
//
// One entry per prop name, in meters:
//   size, center   the box around all parts
//   parts          [cx, cy, cz, sx, sy, sz, kind?, facing?]; kind: none = solid, "glass", "screen" (facing: "+z", "-z"...)
//   kids           other entries drawn together with this one (so they can have their own colour)
// Frame: y = 0 is the floor (or the surface the thing stands on), the front looks toward +z.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../designs/demo/prop-sizes.json');
const out = {};
const r3 = (n) => Math.round(n * 1000) / 1000 || 0;
/** A box from its edges. */
const span = (x0, x1, y0, y1, z0, z1, ...kind) => [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2, x1 - x0, y1 - y0, z1 - z0, ...kind];
/** A box standing at height y, centered on x, z. */
const at = (x, y, z, w, h, d, ...kind) => [x, y + h / 2, z, w, h, d, ...kind];
const move = (parts, dx, dy, dz) => parts.map(([x, y, z, ...rest]) => [x + dx, y + dy, z + dz, ...rest]);
const full = (name) => (name.startsWith('B:') ? `SM_Bld_${name.slice(2)}` : name.startsWith('SM_') ? name : `SM_Prop_${name}`);
function def(names, parts, kids) {
  const lo = [0, 1, 2].map((i) => Math.min(...parts.map((p) => p[i] - p[i + 3] / 2)));
  const hi = [0, 1, 2].map((i) => Math.max(...parts.map((p) => p[i] + p[i + 3] / 2)));
  const entry = {
    size: lo.map((v, i) => r3(hi[i] - v)), center: lo.map((v, i) => r3((hi[i] + v) / 2)),
    parts: parts.map((p) => p.map((v) => (typeof v === 'number' ? r3(v) : v))),
    ...(kids ? { kids: kids.map(full) } : {}),
  };
  for (const n of names.split(' ')) {
    if (out[full(n)]) throw new Error(`${n} is defined twice`);
    out[full(n)] = entry;
  }
}

// ------------------------------------------------------------------ building
const PIECE = 2.5, WALL = 3, THICK = 0.15;
/** A slab w wide and WALL high with rectangular holes [x0, x1, y0, y1]. */
function slab(w, holes, z0 = 0, z1 = THICK) {
  const xs = [...new Set([0, w, ...holes.flatMap((h) => [h[0], h[1]])])].sort((a, b) => a - b);
  const parts = [];
  for (let i = 0; i < xs.length - 1; i++) {
    const [a, b] = [xs[i], xs[i + 1]];
    let y = 0;
    for (const h of holes.filter((o) => o[0] <= a && o[1] >= b).sort((p, q) => p[2] - q[2])) {
      if (h[2] > y) parts.push(span(a, b, y, h[2], z0, z1));
      y = h[3];
    }
    if (y < WALL) parts.push(span(a, b, y, WALL, z0, z1));
  }
  return parts;
}
/** A casing round an opening; a window also gets a sill, a middle bar and its pane. */
function casing([x0, x1, y0, y1], window) {
  const t = 0.06, a = -0.01, b = THICK + 0.01;
  const parts = [span(x0, x0 + t, y0, y1, a, b), span(x1 - t, x1, y0, y1, a, b), span(x0, x1, y1 - t, y1, a, b)];
  if (!window) return parts;
  parts.push(span(x0 - 0.04, x1 + 0.04, y0, y0 + 0.05, a, b + 0.05), span(x0 + t, x1 - t, y0 + 0.05, y1 - t, 0.07, 0.085, 'glass'));
  const bars = Math.max(1, Math.round((x1 - x0) / 0.9) - 1);
  for (let i = 1; i <= bars; i++) { const x = x0 + ((x1 - x0) * i) / (bars + 1); parts.push(span(x - 0.02, x + 0.02, y0, y1, 0.05, 0.105)); }
  return parts;
}
const DOOR = [0.7, 1.8, 0, 2.12], DOOR_LARGE = [1.55, 3.45, 0, 2.2], LIFT = [0.65, 1.85, 0, 2.15];
const WINDOWS = {
  '01': { w: PIECE, holes: [[0.4, 2.1, 0.95, 2.35]] },
  '02': { w: PIECE, holes: [[0.3, 1.15, 0.95, 2.35], [1.35, 2.2, 0.95, 2.35]] },
  '03': { w: PIECE * 2, holes: [[0.6, 4.4, 0.9, 2.4]] },
  '04': { w: PIECE, holes: [[0.55, 1.95, 0.5, 2.45]] },
};
for (const style of ['Blank', 'Trim', 'Baseboard', 'Brick']) {
  const S = `B:Wall_${style}`;
  /** Skirting along the floor (not across doors) and, for "trim", a cornice under the ceiling. */
  const finish = (w, gap) => {
    const parts = [];
    if (style === 'Trim' || style === 'Baseboard') for (const [a, b] of gap ? [[0, gap[0]], [gap[1], w]] : [[0, w]]) parts.push(span(a, b, 0, 0.11, THICK, THICK + 0.015));
    if (style === 'Trim') parts.push(span(0, w, WALL - 0.09, WALL, THICK, THICK + 0.03));
    return parts;
  };
  def(`${S}_01`, [...slab(PIECE, []), ...finish(PIECE)]);
  for (const [n, { w, holes }] of Object.entries(WINDOWS)) def(`${S}_Window_${n}`, [...slab(w, holes), ...holes.flatMap((h) => casing(h, true)), ...finish(w)]);
  def(`${S}_Door_01`, [...slab(PIECE, [DOOR]), ...casing(DOOR), ...finish(PIECE, DOOR)]);
  def(`${S}_Door_Large_01`, [...slab(PIECE * 2, [DOOR_LARGE]), ...casing(DOOR_LARGE), ...finish(PIECE * 2, DOOR_LARGE)]);
  def(`${S}_Elevator_01`, [...slab(PIECE, [LIFT]), ...finish(PIECE, LIFT)], ['B:Elevator_01_Doors']);
}
def('B:Elevator_01_Doors', [span(0.65, 1.245, 0, 2.15, 0.05, 0.09), span(1.255, 1.85, 0, 2.15, 0.05, 0.09), span(0.6, 0.65, 0, 2.2, 0, 0.17), span(1.85, 1.9, 0, 2.2, 0, 0.17), span(0.6, 1.9, 2.15, 2.22, 0, 0.17)]);
def('B:Elevator_01', [span(0.05, 2.45, 0, 0.05, -2.45, 0), span(0.05, 2.45, 0, 2.95, -2.5, -2.42), span(0, 0.08, 0, 2.95, -2.5, 0), span(2.42, 2.5, 0, 2.95, -2.5, 0)]);

const slats = ([x0, x1, y0, y1], state) => {
  const z0 = THICK + 0.012, z1 = z0 + 0.03, top = span(x0, x1, y1 - 0.07, y1, z0, z1 + 0.02);
  if (state === 'Up') return [span(x0, x1, y1 - 0.2, y1, z0, z1 + 0.02)];
  if (state === 'Closed') return [top, span(x0, x1, y0, y1 - 0.07, z0, z1)];
  if (state === 'Down') return [top, span(x0, x1, y0 + (y1 - y0) * 0.35, y1 - 0.07, z0, z1)];
  const n = Math.round((y1 - y0) / 0.14);
  return [top, ...Array.from({ length: n }, (_, i) => { const y = y0 + ((y1 - 0.1 - y0) * i) / n; return span(x0, x1, y, y + 0.05, z0, z1); })];
};
for (const state of ['Open', 'Up', 'Down', 'Closed']) {
  for (const [n, { holes }] of Object.entries(WINDOWS)) def(`B:Wall_Window_Blinds_${state}_${n}`, holes.flatMap((h) => slats(h, state)));
  def(`B:Wall_Glass_Window_Blinds_${state}_01`, slats([0.1, 2.4, 0.15, 2.85], state));
  def(`B:Wall_Glass_Large_Window_Blinds_${state}_01`, [...slats([0.1, 2.45, 0.15, 2.85], state), ...slats([2.55, 4.9, 0.15, 2.85], state)]);
}

/** A glazed wall w wide; door: [x0, x1, head] stays open below the head. */
function glazed(w, door) {
  const a = 0.04, b = 0.11, rail = (x0, x1, y0, y1) => span(x0, x1, y0, y1, a, b), pane = (x0, x1, y0, y1) => span(x0, x1, y0, y1, 0.07, 0.08, 'glass');
  const parts = [rail(0, w, 2.9, WALL), rail(0, 0.05, 0, 2.9), rail(w - 0.05, w, 0, 2.9)];
  const bays = (x0, x1) => {
    parts.push(rail(x0, x1, 0, 0.1));
    const n = Math.max(1, Math.round((x1 - x0) / 1.25));
    for (let i = 0; i < n; i++) {
      const s = x0 + ((x1 - x0) * i) / n, e = x0 + ((x1 - x0) * (i + 1)) / n;
      parts.push(pane(s, e, 0.1, 2.9));
      if (i) parts.push(rail(s - 0.02, s + 0.02, 0.1, 2.9));
    }
  };
  if (!door) { bays(0.05, w - 0.05); return parts; }
  const [x0, x1, head] = door;
  if (x0 > 0.15) bays(0.05, x0);
  bays(x1, w - 0.05);
  parts.push(rail(x0, x1, head, head + 0.05), pane(x0, x1, head + 0.05, 2.9));
  return parts;
}
def('B:Wall_Glass_01', glazed(PIECE));
def('B:Wall_Glass_Large_01', glazed(PIECE * 2));
def('B:Wall_Glass_Door_01', glazed(PIECE, [0.11, 1.2, 2.14]));
def('B:Wall_Glass_Large_Door_01', glazed(PIECE * 2, [1.55, 3.45, 2.2]));
def('B:Wall_Glass_Pillar_01', [span(1.2, 1.26, 0, 2.9, 0.03, 0.12)]);
def('B:Wall_Glass_Pillar_02', [span(1.49, 1.55, 0, 2.9, 0.03, 0.12), span(3.45, 3.51, 0, 2.9, 0.03, 0.12)]);
def('B:Glass_Door_01', [
  span(0.11, 0.17, 0.02, 2.12, 0.1, 0.14), span(1.13, 1.19, 0.02, 2.12, 0.1, 0.14), span(0.17, 1.13, 0.02, 0.14, 0.1, 0.14), span(0.17, 1.13, 2.03, 2.12, 0.1, 0.14),
  span(0.17, 1.13, 0.14, 2.03, 0.115, 0.125, 'glass'), span(1.08, 1.11, 0.85, 1.25, 0.06, 0.18),
]);

/** A door leaf from its hinge at x = 0; side -1 opens the other way round. */
const leaf = (w, h, side = 1, look = 0) => {
  const x = (a, b) => (side > 0 ? [a, b] : [-b, -a]);
  const parts = [span(...x(0.005, w), 0.01, h, -0.022, 0.022), span(...x(w - 0.16, w - 0.05), 1.0, 1.03, -0.07, 0.07)];
  if (look === 1) parts.push(span(...x(0.14, w - 0.2), 0.2, 0.9, -0.03, 0.03), span(...x(0.14, w - 0.2), 1.15, h - 0.2, -0.03, 0.03));
  if (look === 2) parts.push(span(...x(0.12, w - 0.12), 0.06, 0.3, -0.028, 0.028));
  return parts;
};
def('B:Door_01', leaf(1.06, 2.05, 1, 2));
def('B:Door_02 B:Door_03', leaf(1.06, 2.05, 1, 1));
def('B:Door_04 B:Door_05', leaf(1.06, 2.05));
def('B:Door_Large_01_L', leaf(0.945, 2.13, 1, 1));
def('B:Door_Large_01_R', leaf(0.945, 2.13, -1, 1));

def('B:Floor_Wood_01 B:Floor_Carpet_01 B:Floor_Tiles_01 B:Floor_Concrete_01 B:Floor_Panel_01 B:Floor_Grass_01', [span(0, PIECE, 0, 0, 0, PIECE)]);
def('B:Roof_01', [span(0, PIECE, 0, 0.06, 0, PIECE)]);
def('B:Ceiling_01 B:Ceiling_02', [span(0, PIECE, -0.02, 0.02, 0, PIECE)]);
def('B:Ceiling_Panel_01 B:Ceiling_Panel_02', [span(0, PIECE, -0.01, 0.02, 0, PIECE), span(0, PIECE, -0.02, -0.01, 1.235, 1.265), span(1.235, 1.265, -0.02, -0.01, 0, PIECE)]);
def('B:Ceiling_Panel_Light_01', [at(0, -0.05, 0, 1.15, 0.05, 0.55)]);
def('B:Ceiling_Panel_Light_02', [at(0, -0.05, 0, 0.55, 0.05, 0.55)]);
def('B:Ceiling_Aircon_01', [at(0, -0.1, 0, 0.9, 0.1, 0.9), at(0, -0.13, 0, 0.45, 0.03, 0.45)]);
const panels = (cols, rows, gap) => {
  const parts = [span(0, PIECE, 0, WALL, 0, 0.16)];
  const w = PIECE / cols, h = WALL / rows;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) parts.push(span(i * w + gap, (i + 1) * w - gap, j * h + gap, (j + 1) * h - gap, 0.16, 0.19));
  return parts;
};
def('B:FeatureWall_Wood_01', panels(10, 1, 0.015));
def('B:FeatureWall_Slate_01', panels(1, 8, 0.01));
def('B:FeatureWall_Square_01', panels(4, 5, 0.02));
def('B:FeatureWall_Square_02', panels(3, 3, 0.03));
def('B:Pillar_Exterior_01 B:Pillar_Exterior_02 B:Pillar_Exterior_03 B:Pillar_Exterior_04', [at(0, 0, 0, 0.4, WALL, 0.4), at(0, 0, 0, 0.46, 0.25, 0.46)]);
def('B:Pillar_Interior_01 B:Pillar_Interior_02 B:Pillar_Interior_03 B:Pillar_Interior_04', [at(0, 0, 0, 0.32, WALL, 0.32), at(0, 0, 0, 0.36, 0.11, 0.36)]);
def('B:Roof_Side_01 B:Roof_Side_02', [span(0, PIECE, 0, 0.12, -0.12, 0.12), span(0, PIECE, 0.12, 0.15, -0.14, 0.14)]);
def('B:Roof_Side_Corner_01', [at(0, 0, 0, 0.5, 0.17, 0.5)]);
def('Spouting_01 Spouting_02 Spouting_03', [at(0, 0, 0, 0.09, 2.9, 0.09), at(0, 0.6, 0, 0.13, 0.05, 0.13), at(0, 1.9, 0, 0.13, 0.05, 0.13)]);
def('Spouting_Top_01', [at(0, 2.85, 0, 0.24, 0.22, 0.24)]);

// ------------------------------------------------------------------ tables and storage
const legs4 = (w, d, h, t = 0.05, inset = 0.05) => [-1, 1].flatMap((sx) => [-1, 1].map((sz) => at(sx * (w / 2 - inset - t / 2), 0, sz * (d / 2 - inset - t / 2), t, h, t)));
const table = (w, d, h, top = 0.04) => [at(0, h - top, 0, w, top, d), ...legs4(w, d, h - top)];
/** A round top out of three crossed boxes on a column and a foot. */
const round = (w, h) => [at(0, h - 0.04, 0, w, 0.04, w * 0.42), at(0, h - 0.04, 0, w * 0.42, 0.04, w), at(0, h - 0.041, 0, w * 0.76, 0.04, w * 0.76), at(0, 0.03, 0, 0.08, h - 0.07, 0.08), at(0, 0, 0, w * 0.45, 0.03, w * 0.45)];
/** A desk: top, side panels, a back panel and (optional) a drawer unit on the right, open toward +z where one sits. */
const desk = (w, d, h, drawers) => [
  at(0, h - 0.04, 0, w, 0.04, d), at(-w / 2 + 0.05, 0, 0, 0.04, h - 0.04, d - 0.1), at(w / 2 - 0.05, 0, 0, 0.04, h - 0.04, d - 0.1), at(0, 0.3, -d / 2 + 0.08, w - 0.14, h - 0.34, 0.02),
  ...(drawers ? [at(-w / 2 + 0.29, 0.1, 0, 0.4, h - 0.14, d - 0.14), ...[0, 1, 2].map((i) => at(-w / 2 + 0.29, 0.13 + i * 0.19, d / 2 - 0.06, 0.36, 0.17, 0.02))] : []),
];
def('Desk_01', desk(1.9, 0.85, 0.75, true));
def('Desk_02', desk(1.6, 0.8, 0.75));
def('Desk_03', [...desk(2.15, 0.95, 0.75, true), at(0.78, 0.1, 0, 0.4, 0.61, 0.81)]);
def('Desk_04', desk(2.05, 0.88, 0.75));
def('Desk_05 Desk_06', desk(1.8, 0.85, 0.75, true));
def('Desk_Standing_01', [at(0, 1.01, 0, 1.6, 0.04, 0.8), at(-0.6, 0.04, 0, 0.08, 0.97, 0.08), at(0.6, 0.04, 0, 0.08, 0.97, 0.08), at(-0.6, 0, 0, 0.08, 0.04, 0.7), at(0.6, 0, 0, 0.08, 0.04, 0.7)]);
def('Desk_Treadmill_01', [at(0, 0.99, -0.2, 1.5, 0.04, 0.7), at(-0.65, 0, -0.2, 0.08, 0.99, 0.6), at(0.65, 0, -0.2, 0.08, 0.99, 0.6), at(0, 0, 0.35, 0.75, 0.16, 1.6)]);
def('Table_02', table(1.3, 1.3, 0.75));
def('Table_Round_01', round(1.15, 0.75));
def('Table_Round_02', round(1.3, 0.75));
def('Table_Conference_01', [at(0, 0.7, 0, 3.4, 0.05, 2.1), at(0, 0.7, 0, 4.0, 0.049, 1.3), at(-1.1, 0, 0, 0.5, 0.7, 0.9), at(1.1, 0, 0, 0.5, 0.7, 0.9), at(0, 0.35, 0, 1.8, 0.3, 0.06)]);
def('Table_Conference_02', table(2.6, 1.2, 0.75, 0.05));
def('Table_Conference_03', [at(0, 0.7, 0, 2.7, 0.05, 1.7), at(0, 0.75, 0, 2.4, 0.16, 0.95), at(-0.8, 0, 0, 0.3, 0.7, 1.1), at(0.8, 0, 0, 0.3, 0.7, 1.1)]);
def('Table_Drafting_01', table(1.4, 0.8, 0.9));
def('CoffeeTable_01', [...table(1.0, 0.65, 0.42), at(0, 0.14, 0, 0.86, 0.02, 0.5)]);
def('CoffeeTable_02', [at(0, 0.46, 0, 0.98, 0.05, 0.66), at(-0.4, 0, 0, 0.05, 0.46, 0.56), at(0.4, 0, 0, 0.05, 0.46, 0.56)]);
def('CoffeeTable_03', [at(0, 0.48, 0, 0.8, 0.05, 0.8), at(0, 0, 0, 0.5, 0.48, 0.5)]);

/** Open shelves: the surfaces are where Furniture.tsx puts the books. */
function shelf(w, d, levels, top, cols = 1) {
  const t = 0.03, parts = [at(-w / 2 + t / 2, 0, 0, t, top, d), at(w / 2 - t / 2, 0, 0, t, top, d), span(-w / 2, w / 2, 0, top, -d / 2, -d / 2 + 0.02)];
  if (levels[0] > 0.2) parts.push(span(-w / 2 + t, w / 2 - t, 0.05, levels[0], -d / 2 + 0.02, d / 2 - 0.01)); // a closed cupboard below
  for (const y of [...levels, top]) parts.push(span(-w / 2, w / 2, y - t, y, -d / 2 + 0.02, d / 2));
  for (let i = 1; i < cols; i++) parts.push(at(-w / 2 + (w * i) / cols, 0, 0, t, top, d - 0.02));
  return parts;
}
def('Shelf_01', shelf(1.13, 0.36, [0.04, 0.45, 0.9, 1.36], 1.81));
def('Shelf_02', shelf(2.13, 0.4, [0.36, 0.78, 1.19], 1.6, 2));
def('Shelf_03', shelf(1.4, 0.55, [0.43, 0.93, 1.43], 1.93));
def('Shelf_04', shelf(1.03, 0.5, [0.27, 0.68], 1.09));
def('Shelf_05', shelf(1.28, 0.38, [0.63, 0.93, 1.23], 1.52));
def('Shelf_06', shelf(1.33, 0.38, [0.06, 0.34, 0.62], 0.89));
def('Shelf_07', shelf(3.03, 0.4, [0.04, 0.44, 0.85, 1.25], 1.67, 6));
def('Shelf_Wall_01', [0.02, 0.26, 0.51].map((y) => at(0, y, 0, 1.0, 0.02, 0.28)));
def('Shelf_Wall_02', [span(-0.72, 0.72, -0.02, 0, 0, 0.34), span(-0.72, 0.72, 0.31, 0.33, 0, 0.34), span(-0.72, 0.72, 0.64, 0.66, 0, 0.34), span(-0.74, -0.72, -0.02, 0.8, 0, 0.34), span(0.72, 0.74, -0.02, 0.8, 0, 0.34)]);
def('Shelf_Wall_03', [span(-0.5, 0.5, 0, 0.03, 0, 0.26)]);
const drawers = (w, h, d, n) => [at(0, 0, 0, w, h, d), ...Array.from({ length: n }, (_, i) => at(0, 0.03 + (i * (h - 0.05)) / n, d / 2 + 0.005, w - 0.05, (h - 0.05) / n - 0.03, 0.012)), ...Array.from({ length: n }, (_, i) => at(0, 0.03 + ((i + 0.7) * (h - 0.05)) / n, d / 2 + 0.02, 0.14, 0.02, 0.02))];
def('Cabinets_01', drawers(0.48, 1.19, 0.55, 4));
def('Cabinets_02', drawers(0.95, 0.76, 0.6, 2));
def('Cabinets_03', drawers(0.48, 1.51, 0.55, 5));

// ------------------------------------------------------------------ seats (front toward +z)
/** An office chair on a star foot. */
const swivel = (w, seat, top, arms) => [
  at(0, 0, 0, 0.56, 0.05, 0.08), at(0, 0, 0, 0.08, 0.05, 0.56), at(0, 0.05, 0, 0.06, seat - 0.13, 0.06), at(0, seat - 0.08, 0.02, w, 0.08, 0.5), at(0, seat + 0.08, -0.25, w - 0.04, top - seat - 0.08, 0.07),
  ...(arms ? [-1, 1].flatMap((s) => [at(s * (w / 2 + 0.03), seat + 0.2, 0, 0.05, 0.04, 0.32), at(s * (w / 2 + 0.03), seat - 0.04, -0.05, 0.04, 0.24, 0.05)]) : []),
];
const chair = (w, d, seat, top) => [at(0, seat - 0.05, 0, w, 0.05, d), at(0, seat + 0.1, -d / 2 + 0.02, w, top - seat - 0.1, 0.04), ...legs4(w, d, seat - 0.05, 0.035, 0.02)];
def('Chair_01 Chair_07', chair(0.46, 0.46, 0.46, 0.86));
def('Chair_02', [...chair(0.54, 0.52, 0.46, 0.88), at(-0.29, 0.62, 0, 0.05, 0.04, 0.44), at(0.29, 0.62, 0, 0.05, 0.04, 0.44)]);
def('Chair_03', chair(0.42, 0.42, 0.46, 0.82));
def('Chair_04', swivel(0.48, 0.46, 0.9));
def('Chair_05', swivel(0.5, 0.46, 0.98, true));
def('Chair_06', swivel(0.52, 0.46, 1.0, true));
def('Chair_08', chair(0.48, 0.48, 0.45, 0.8));
def('Chair_09', swivel(0.46, 0.45, 0.85));
def('Chair_10', [...swivel(0.58, 0.48, 1.24, true), at(0, 1.05, -0.2, 0.34, 0.15, 0.05)]);
def('Chair_11', [at(0, 0.64, 0, 0.4, 0.05, 0.38), at(0, 0.72, -0.18, 0.38, 0.2, 0.03), at(0, 0.03, 0, 0.06, 0.61, 0.06), at(0, 0, 0, 0.42, 0.03, 0.42)]);
def('Chair_BeanBag_01 Chair_BeanBag_02 Chair_BeanBag_03 Chair_BeanBag_04', [at(0, 0, 0.03, 0.72, 0.1, 0.7), at(0, 0.1, 0.02, 0.84, 0.18, 0.82), at(0, 0.28, -0.04, 0.7, 0.12, 0.66), at(0, 0.4, -0.18, 0.5, 0.18, 0.32)]);
const couch = (w, d, seats, arms = true) => {
  const a = arms ? 0.18 : 0.04, inner = (w - a * 2) / seats;
  return [
    at(0, 0.08, 0, w - 0.02, 0.2, d - 0.04), at(0, 0.28, -d / 2 + 0.11, w - a, 0.52, 0.2), ...Array.from({ length: seats }, (_, i) => at(-w / 2 + a + inner * (i + 0.5), 0.28, 0.1, inner - 0.02, 0.18, d - 0.22)),
    ...(arms ? [-1, 1].map((s) => at(s * (w / 2 - a / 2), 0.08, 0.02, a, 0.52, d - 0.04)) : []), ...legs4(w, d, 0.08, 0.05, 0.08),
  ];
};
def('Couch_01 Couch_04', couch(1.8, 0.88, 2));
def('Couch_02', couch(1.88, 0.88, 2));
def('Couch_03', couch(2.25, 0.86, 3));
def('Couch_05', couch(1.85, 0.86, 3, false));
def('Couch_06', couch(2.1, 0.86, 3, false));
def('Outdoor_Seat_01', [at(0, 0.38, 0, 1.6, 0.07, 0.45), at(-0.6, 0, 0, 0.1, 0.38, 0.4), at(0.6, 0, 0, 0.1, 0.38, 0.4)]);

// ------------------------------------------------------------------ office partitions, boards, big machines
const partition = (w, h) => [span(-w, 0, 0.08, h - 0.03, -0.025, 0.025), span(-w, 0, h - 0.03, h, -0.032, 0.032), span(-w, 0, 0, 0.08, -0.032, 0.032)];
def('CubicalWall_01', partition(2, 1.36));
def('CubicalWall_01_Half', partition(1, 1.36));
def('CubicalWall_Tall_01', partition(2, 1.9));
def('CubicalWall_Tall_01_Half', partition(1, 1.9));
def('CubicalWall_Pillar_01', [at(0, 0, 0, 0.07, 1.38, 0.07)]);
def('CubicalWall_Pillar_Tall_01', [at(0, 0, 0, 0.07, 1.92, 0.07)]);
def('Divider_01', move(partition(1.6, 1.5), 0, 0, 0.03));
def('Divider_Half_01', move(partition(0.8, 1.5), 0, 0, 0.03));
def('Divider_Folding_01', [-0.6, 0, 0.6].map((x) => at(x, 0.03, 0, 0.57, 1.7, 0.04)));
const board = (w, h, y = -h / 2, d = 0.04) => [span(-w / 2 + 0.03, w / 2 - 0.03, y + 0.03, y + h - 0.03, 0, d - 0.01), span(-w / 2, w / 2, y, y + 0.03, 0, d), span(-w / 2, w / 2, y + h - 0.03, y + h, 0, d), span(-w / 2, -w / 2 + 0.03, y, y + h, 0, d), span(w / 2 - 0.03, w / 2, y, y + h, 0, d)];
def('Whiteboard_01', [...board(1.5, 1.02, -0.51, 0.05), span(-0.35, 0.35, -0.53, -0.51, 0, 0.1)]);
def('Whiteboard_02', [...move(board(1.7, 1.1, 0.75), 0, 0, -0.02), at(-0.87, 0.05, 0, 0.04, 1.82, 0.04), at(0.87, 0.05, 0, 0.04, 1.82, 0.04), at(-0.87, 0, 0, 0.05, 0.05, 0.55), at(0.87, 0, 0, 0.05, 0.05, 0.55)]);
def('Blackboard_01', move(board(1.6, 1.0), 0, 0, 0));
def('Darkboard_01', board(1.8, 1.1));
def('CorkBoard_01', board(1.7, 1.15, 0));
def('CorkBoard_02', board(1.2, 0.9, 0));
def('CorkBoard_03', board(2.0, 1.45, 0));
def('Presentation_Chart_01', [at(0, 0.85, 0, 0.72, 0.98, 0.03), at(0, 1.83, 0, 0.76, 0.04, 0.05), at(-0.3, 0, 0.12, 0.035, 0.9, 0.035), at(0.3, 0, 0.12, 0.035, 0.9, 0.035), at(0, 0, -0.32, 0.035, 0.9, 0.035), at(0, 0.82, 0.03, 0.6, 0.025, 0.06)]);
def('ProjectorScreen_01', [span(-1.2, 1.2, -0.7, 0.68, 0.03, 0.04), span(-1.27, 1.27, 0.68, 0.78, 0, 0.1), span(-1.2, 1.2, -0.74, -0.7, 0.02, 0.05)]);
def('ProjectorScreen_02_Up', [span(-1.25, 1.25, -0.13, 0, 0, 0.13)]);
def('Photocopier_01', [at(0, 0, 0, 0.8, 0.88, 0.58), at(0, 0.88, 0, 0.84, 0.13, 0.6), at(0.54, 0.6, 0, 0.26, 0.04, 0.4), at(-0.54, 0.45, 0, 0.26, 0.28, 0.42), at(0.2, 1.01, 0.22, 0.24, 0.03, 0.12, 'screen', '+y'), ...[0.1, 0.32, 0.54].map((y) => at(0, y, 0.295, 0.72, 0.18, 0.015))]);
def('Photocopier_02', [at(0, 0, 0, 0.52, 0.32, 0.46), at(0, 0.32, 0, 0.54, 0.08, 0.48), at(-0.34, 0.14, 0, 0.18, 0.03, 0.32), at(0.15, 0.4, 0.17, 0.16, 0.02, 0.08, 'screen', '+y')]);
const rack = (units) => [at(-0.41, 0, 0, 0.05, 2.05, 0.86), at(0.41, 0, 0, 0.05, 2.05, 0.86), at(0, 2.05, 0, 0.87, 0.05, 0.86), at(0, 0, 0, 0.87, 0.06, 0.86), at(0, 0.06, -0.41, 0.8, 1.99, 0.03), ...units.map(([y, h]) => at(0, y, 0, 0.74, h, 0.76))];
def('Server_Cabinet_01 Server_Cabinet_02', rack([[0.2, 0.2], [0.9, 0.12]]));
def('Server_Cabinet_01_Full', rack([[0.12, 0.3], [0.46, 0.3], [0.8, 0.16], [1.0, 0.16], [1.2, 0.3], [1.54, 0.16], [1.74, 0.2]]));
def('Server_Cabinet_02_Full', rack([[0.12, 0.16], [0.32, 0.16], [0.52, 0.44], [1.0, 0.3], [1.34, 0.3], [1.68, 0.26]]));
def('Server_Cabinet_03_Full', rack([[0.12, 0.44], [0.6, 0.44], [1.08, 0.44], [1.56, 0.36]]));

// ------------------------------------------------------------------ on the desk
const screenOn = (x, y, z, w, h, t = 0.035) => [at(x, y, z, w, h, t), [x, y + h / 2, z + t / 2 + 0.002, w - 0.03, h - 0.03, 0.004, 'screen', '+z']];
const stand = (x, y) => [at(x, 0, -0.02, 0.24, 0.015, 0.18), at(x, 0.015, -0.03, 0.05, y, 0.03)];
def('Computer_Monitor_01', [...screenOn(0, 0.14, 0, 0.56, 0.34), ...stand(0, 0.24)]);
def('Computer_Monitor_02', [at(0, 0.155, 0.045, 0.68, 0.4, 0.04), ...stand(0, 0.28)]); // Furniture.tsx puts the live picture on it
def('Computer_Monitor_03', [...screenOn(0, 0.13, 0, 0.6, 0.36), ...stand(0, 0.24)]);
def('Computer_Monitor_04', [...screenOn(0, 0.12, 0, 0.5, 0.4), ...stand(0, 0.24)]);
def('Computer_Monitor_05', [...screenOn(0, 0.15, 0, 0.72, 0.41), ...stand(0, 0.26)]);
def('Computer_Monitor_Curved_01', [...screenOn(0, 0.14, 0, 0.84, 0.36), ...stand(0, 0.25)]);
def('Computer_Monitor_Double_01', [...screenOn(-0.29, 0.14, 0, 0.56, 0.34), ...screenOn(0.29, 0.14, 0, 0.56, 0.34), ...stand(0, 0.24), at(0, 0.28, -0.03, 0.6, 0.04, 0.03)]);
def('Computer_Monitor_Triple_01', [...[-0.54, 0, 0.54].flatMap((x) => screenOn(x, 0.14, 0, 0.52, 0.32)), ...stand(0, 0.24), at(0, 0.28, -0.03, 1.1, 0.04, 0.03)]);
def('Computer_Setup_01', [...screenOn(0, 0.13, -0.08, 0.52, 0.34), at(0, 0, -0.08, 0.4, 0.13, 0.36), at(0, 0, 0.24, 0.42, 0.03, 0.14)]);
def('Monitor_Crt_01', [at(0, 0.03, 0.02, 0.44, 0.38, 0.12), at(0, 0.07, -0.16, 0.34, 0.3, 0.26), [0, 0.23, 0.083, 0.34, 0.27, 0.006, 'screen', '+z'], at(0, 0, 0, 0.28, 0.03, 0.26)]);
def('TV_Wall_01', [span(-0.75, 0.75, -0.44, 0.44, 0.13, 0.2), span(-0.2, 0.2, -0.15, 0.15, 0, 0.13)]);
const laptop = (w, dir) => [at(0, 0, 0, w, 0.018, w * 0.68), at(0, 0.018, (-dir * w * 0.68) / 2, w, w * 0.64, 0.012), [0, 0.018 + w * 0.32, (-dir * w * 0.68) / 2 + dir * 0.008, w - 0.03, w * 0.58, 0.003, 'screen', dir > 0 ? '+z' : '-z']];
def('Laptop_01', laptop(0.34, 1));
def('Laptop_02', laptop(0.38, 1));
def('Laptop_Folding_01', laptop(0.32, -1));
def('Laptop_Folding_02', laptop(0.36, -1));
def('LaptopStand_01', [at(0, 0.09, 0, 0.3, 0.012, 0.26), at(-0.13, 0, 0, 0.02, 0.09, 0.22), at(0.13, 0, 0, 0.02, 0.09, 0.22)]);
def('LaptopStand_02', [at(0, 0.19, 0, 0.32, 0.015, 0.28), at(0, 0, -0.08, 0.06, 0.19, 0.05), at(0, 0, 0, 0.26, 0.015, 0.24)]);
const lamp = (h, reach, head = 0.14) => [at(0, 0, 0, 0.16, 0.02, 0.16), at(0, 0.02, 0, 0.025, h - 0.02, 0.025), at(0, h - 0.02, reach / 2, 0.025, 0.025, reach), at(0, h - 0.08, reach, head, 0.07, head)];
def('Desklamp_01 DeskLamp_05', lamp(0.44, 0.2));
def('Desklamp_02 DeskLamp_06', lamp(0.4, 0.16, 0.18));
def('Desklamp_03 DeskLamp_07', lamp(0.48, 0.22, 0.12));
def('Desklamp_04 DeskLamp_08', lamp(0.36, 0.18, 0.16));
def('Phone_Desk_01', [at(0.03, 0, 0, 0.2, 0.05, 0.2), at(-0.09, 0.03, 0, 0.05, 0.05, 0.21), at(0.05, 0.05, -0.05, 0.1, 0.02, 0.05)]);
def('Phone_Rotary_01', [at(0, 0, 0, 0.2, 0.09, 0.18), at(0, 0.09, 0.02, 0.1, 0.02, 0.1), at(0, 0.12, -0.05, 0.24, 0.04, 0.05)]);
def('Phone_Conference_01', [at(0, 0, 0, 0.3, 0.04, 0.12), at(0, 0, 0, 0.12, 0.05, 0.3)]);
def('Typewriter_01', [at(0, 0, 0, 0.38, 0.1, 0.34), at(0, 0.1, -0.08, 0.36, 0.08, 0.16), at(0, 0.18, -0.1, 0.44, 0.05, 0.05), at(0, 0.18, -0.13, 0.22, 0.17, 0.01)]);
def('Globe_01', [at(0, 0, 0, 0.2, 0.03, 0.2), at(0, 0.03, 0, 0.03, 0.08, 0.03), at(0, 0.11, 0, 0.28, 0.2, 0.2), at(0, 0.11, 0, 0.2, 0.2, 0.28), at(0, 0.07, 0, 0.2, 0.28, 0.2)]);
def('Trophy_01', [at(0, 0, 0, 0.16, 0.08, 0.16), at(0, 0.08, 0, 0.05, 0.12, 0.05), at(0, 0.2, 0, 0.17, 0.2, 0.17), at(0, 0.27, 0, 0.29, 0.03, 0.03)]);
const figure = (h) => [at(-0.025, 0.015, 0, 0.03, h * 0.4, 0.035), at(0.025, 0.015, 0, 0.03, h * 0.4, 0.035), at(0, 0.015 + h * 0.4, 0, 0.09, h * 0.33, 0.045), at(0, 0.015 + h * 0.75, 0, 0.05, h * 0.2, 0.05), at(0, 0, 0, 0.12, 0.015, 0.09)];
def('Figure_Knight_01', figure(0.2));
def('Figure_Goblin_01', figure(0.14));
def('Figure_Viking_01', figure(0.18));
def('Figure_Cowgirl_01', figure(0.19));
def('DeskToy_NewtownsCradle_01', [at(0, 0, 0, 0.17, 0.02, 0.12), ...legs4(0.17, 0.12, 0.15, 0.008, 0.004), at(0, 0.15, -0.05, 0.17, 0.008, 0.008), at(0, 0.15, 0.05, 0.17, 0.008, 0.008), at(0, 0.035, 0, 0.12, 0.025, 0.025)]);
def('OHP_01', [at(0, 0, 0, 0.36, 0.2, 0.36), at(0.15, 0.2, -0.15, 0.025, 0.4, 0.025), at(0.07, 0.58, -0.07, 0.2, 0.03, 0.2), at(0, 0.52, 0, 0.12, 0.09, 0.12)]);
def('Printer_01', [at(0, 0, 0, 0.46, 0.22, 0.36), at(0, 0.22, -0.1, 0.34, 0.14, 0.03), at(0, 0.05, 0.22, 0.3, 0.02, 0.16)]);

// ------------------------------------------------------------------ plants
/** A pot with leaves: a few boxes that grow wider and then narrow again. */
const plant = (w, h, pot = 0.3) => {
  const y = h * pot, g = h - y;
  return [at(0, 0, 0, w * 0.5, y, w * 0.5), at(0, y, 0, w * 0.7, g * 0.4, w * 0.62), at(0.03 * w, y + g * 0.25, 0, w * 0.62, g * 0.45, w), at(-0.04 * w, y + g * 0.35, 0.04 * w, w, g * 0.35, w * 0.55), at(0, y + g * 0.68, 0, w * 0.48, g * 0.32, w * 0.5)];
};
/** A pot, a stem and a crown on top. */
const tree = (w, h) => [at(0, 0, 0, w * 0.5, h * 0.22, w * 0.5), at(0, h * 0.22, 0, 0.05, h * 0.3, 0.05), at(0, h * 0.5, 0, w, h * 0.26, w * 0.7), at(0, h * 0.46, 0, w * 0.7, h * 0.36, w), at(0, h * 0.78, 0, w * 0.55, h * 0.22, w * 0.55)];
def('Plant_01', plant(0.65, 1.15));
def('Plant_02', plant(0.52, 0.95));
def('Plant_03', plant(0.4, 0.28, 0.45));
def('Plant_04', tree(0.75, 1.5));
def('Plant_05', plant(0.7, 1.35));
def('Plant_06', tree(0.72, 1.65));
def('Plant_07', [at(0, 0, 0, 2.2, 0.42, 1.1), ...[-0.75, 0, 0.75].flatMap((x, i) => [at(x, 0.42, 0, 0.66, 0.4 + i * 0.1, 0.8), at(x, 0.6, 0.05, 0.45, 0.6 + (i % 2) * 0.2, 0.5)])]);
def('Plant_08', plant(0.28, 0.36));
def('Plant_09', plant(0.28, 0.34, 0.4));
def('Plant_10', plant(0.46, 0.8));
def('Plant_11', plant(0.2, 0.28, 0.4));
def('Plant_12', tree(0.78, 1.75));
def('Plant_13', plant(0.76, 1.55, 0.25));
def('Plant_14', tree(0.74, 1.45));
def('Plant_Flowers_01 Plant_Flowers_02 Flowers_02', [at(0, 0, 0, 0.1, 0.16, 0.1), at(0, 0.16, 0, 0.2, 0.1, 0.18), at(0.02, 0.22, 0, 0.16, 0.12, 0.2)]);
def('Tree_Round_01', tree(1.2, 2.4));
def('Small_Hedge_01', [at(0, 0, 0, 1.2, 0.6, 0.45)]);

// ------------------------------------------------------------------ kitchen (counters: x from -1 to 0, depth 1 m, top at 0.95)
const counter = [span(-1, 0, 0.1, 0.9, 0, 0.92), span(-1, 0, 0, 0.1, 0, 0.86), span(-1, 0, 0.9, 0.95, 0, 1.0), span(-0.97, -0.515, 0.14, 0.86, 0.92, 0.94), span(-0.485, -0.03, 0.14, 0.86, 0.92, 0.94)];
def('Kitchen_Counter_01', counter);
def('Kitchen_CounterSink_01', [...counter, span(-0.52, -0.48, 0.95, 1.22, 0.16, 0.2), span(-0.52, -0.48, 1.19, 1.22, 0.2, 0.42), span(-0.8, -0.2, 0.95, 0.962, 0.26, 0.76)]);
def('Kitchen_CounterSink_Dishes_01', [span(-0.95, -0.82, 0.95, 1.13, 0.35, 0.65), span(-0.18, -0.05, 0.95, 1.07, 0.35, 0.55)]);
def('Kitchen_Cabinet_01', [span(-1, 0, 0, 0.75, 0, 0.35), span(-0.98, -0.51, 0.02, 0.73, 0.35, 0.37), span(-0.49, -0.02, 0.02, 0.73, 0.35, 0.37)]);
const fridge = (w, h, d, split) => [at(0, 0.04, -0.02, w, h - 0.04, d - 0.06), at(0, 0, -0.02, w - 0.06, 0.04, d - 0.1), at(0, 0.06, d / 2 - 0.03, w - 0.02, split - 0.07, 0.05), at(0, split + 0.01, d / 2 - 0.03, w - 0.02, h - split - 0.03, 0.05), at(w / 2 - 0.08, split - 0.42, d / 2 + 0.01, 0.025, 0.36, 0.03), at(w / 2 - 0.08, split + 0.06, d / 2 + 0.01, 0.025, 0.24, 0.03)];
def('Fridge_01', fridge(1.0, 1.9, 0.76, 1.2));
def('Fridge_02', fridge(0.78, 1.75, 0.72, 1.15));
def('MiniFridge_01', [at(0, 0.03, 0, 0.55, 0.8, 0.54), at(0, 0.05, 0.285, 0.53, 0.76, 0.03), at(0.2, 0.5, 0.31, 0.025, 0.2, 0.025)]);
def('CoffeeMachine_01', [at(0, 0, -0.06, 0.5, 0.5, 0.34), at(0, 0.32, 0.14, 0.5, 0.18, 0.12), at(0, 0, 0.16, 0.44, 0.05, 0.22), at(-0.1, 0.24, 0.16, 0.05, 0.08, 0.05), at(0.1, 0.24, 0.16, 0.05, 0.08, 0.05)]);
def('CoffeeMachine_Small_01', [at(0, 0, -0.04, 0.24, 0.34, 0.2), at(0, 0.22, 0.1, 0.24, 0.12, 0.1), at(0, 0, 0.1, 0.22, 0.03, 0.12)]);
def('CoffeeMachine_Dripper_01', [at(0, 0, 0, 0.24, 0.04, 0.26), at(0, 0.04, -0.09, 0.22, 0.24, 0.08), at(0, 0.26, 0, 0.24, 0.1, 0.26)]);
def('VendingMachine_01', [at(0, 0.05, -0.03, 1.1, 1.85, 0.72), at(0, 0, -0.03, 1.0, 0.05, 0.6), span(-0.5, 0.2, 0.5, 1.8, 0.33, 0.35, 'glass'), span(0.26, 0.5, 0.9, 1.5, 0.33, 0.36), span(-0.45, 0.15, 0.16, 0.36, 0.33, 0.36)]);
def('WaterCooler_01', [at(0, 0, 0, 0.34, 0.95, 0.34), at(0, 0.95, 0, 0.16, 0.04, 0.16), at(0, 0.99, 0, 0.27, 0.34, 0.27, 'glass'), at(0, 0.68, 0.18, 0.18, 0.03, 0.04)]);
def('FruitBowl_01', [at(0, 0, 0, 0.14, 0.02, 0.14), at(0, 0.02, 0, 0.3, 0.06, 0.3), at(-0.05, 0.08, 0.03, 0.09, 0.07, 0.09), at(0.06, 0.08, -0.03, 0.09, 0.08, 0.09)]);
def('Pan_01', [at(0, 0, 0, 0.26, 0.05, 0.26), at(0, 0.025, 0.22, 0.03, 0.02, 0.2)]);
def('Pot_01', [at(0, 0, 0, 0.26, 0.15, 0.26), at(0, 0.15, 0, 0.27, 0.02, 0.27), at(0, 0.1, 0, 0.36, 0.02, 0.05)]);
def('Pot_Spilled_01', [at(0, 0, -0.1, 0.24, 0.2, 0.22), at(0, 0, 0.16, 0.36, 0.02, 0.34)]);

// ------------------------------------------------------------------ restrooms
const VANITY = 2.45;
def('Bathroom_Sink_01 Bathroom_Sink_02', [span(0.05, VANITY, 0.25, 0.9, 0, 0.6), span(0.02, VANITY + 0.03, 0.9, 0.95, 0, 0.66), ...[0.45, 1.25, 2.05].flatMap((x) => [span(x - 0.22, x + 0.22, 0.95, 0.985, 0.18, 0.54), span(x - 0.02, x + 0.02, 0.95, 1.1, 0.07, 0.11), span(x - 0.02, x + 0.02, 1.08, 1.1, 0.11, 0.24)])]);
def('Bathroom_Mirror_01', [span(0.1, 2.4, 1.2, 2.2, 0, 0.02), span(0.14, 2.36, 1.24, 2.16, 0.02, 0.028, 'glass')]);
def('Bathroom_Light_01', [span(0.5, 2.0, -0.6, -0.53, 0, 0.1)]);
def('ToiletStalls_01', [0, 1.04, 2.08].map((x) => span(-x - 0.02, -x + 0.02, 0.12, 2.0, 0, 1.5)).concat([0, 1.04].flatMap((x) => [span(-x - 0.22, -x, 0.12, 2.0, 1.48, 1.52), span(-x - 0.84, -x - 0.24, 0.15, 1.95, 1.48, 1.52), span(-x - 1.04, -x - 0.86, 0.12, 2.0, 1.48, 1.52)]), [span(-2.1, 0.02, 2.0, 2.05, 1.47, 1.53)]));
def('Toilet_01', [span(-0.2, 0.2, 0.4, 0.8, 0, 0.18), span(-0.12, 0.12, 0, 0.3, 0.05, 0.5), span(-0.19, 0.19, 0.3, 0.42, 0.16, 0.66), span(-0.2, 0.2, 0.42, 0.45, 0.18, 0.67)]);
def('Urinal_02', [-0.75, 0, 0.75].flatMap((x) => [span(x - 0.17, x + 0.17, 0.5, 1.15, 0, 0.12), span(x - 0.17, x + 0.17, 0.5, 0.66, 0.12, 0.34)]).concat([-0.375, 0.375].map((x) => span(x - 0.015, x + 0.015, 0.45, 1.35, 0, 0.4))));
def('HandDryer_01', [span(-0.14, 0.14, 1.1, 1.4, 0, 0.2)]);

// ------------------------------------------------------------------ games and rest room
const pool = (w, d) => [at(0, 0.66, 0, w - 0.1, 0.23, d - 0.1), span(-w / 2, w / 2, 0.82, 0.94, -d / 2, -d / 2 + 0.12), span(-w / 2, w / 2, 0.82, 0.94, d / 2 - 0.12, d / 2), span(-w / 2, -w / 2 + 0.12, 0.82, 0.94, -d / 2, d / 2), span(w / 2 - 0.12, w / 2, 0.82, 0.94, -d / 2, d / 2), ...legs4(w, d, 0.66, 0.16, 0.14)];
def('PoolTable_01', pool(2.8, 1.55));
def('PoolTable_02', pool(2.7, 1.5));
def('PoolTriangle_01', [at(0, 0, 0.13, 0.28, 0.04, 0.02), at(-0.07, 0, 0, 0.02, 0.04, 0.26), at(0.07, 0, 0, 0.02, 0.04, 0.26)]);
def('PoolCue_01', [[0, 0, 0, 0.025, 0.025, 1.42]]);
def('TableFootball_01', [at(0, 0.62, 0, 0.7, 0.18, 1.3), span(-0.37, -0.33, 0.62, 0.92, -0.67, 0.67), span(0.33, 0.37, 0.62, 0.92, -0.67, 0.67), span(-0.37, 0.37, 0.62, 0.92, -0.67, -0.63), span(-0.37, 0.37, 0.62, 0.92, 0.63, 0.67), ...[-0.42, -0.14, 0.14, 0.42].map((z) => at(0, 0.87, z, 1.0, 0.02, 0.02)), ...legs4(0.74, 1.34, 0.62, 0.09, 0.03)]); // rods across
def('TableTennis_01', [at(0, 0.72, 0, 2.74, 0.04, 1.52), at(0, 0.76, 0, 0.02, 0.15, 1.7), ...legs4(2.74, 1.52, 0.72, 0.06, 0.25)]);
def('ArcadeMachine_01', [at(0, 0, -0.04, 0.7, 0.85, 0.72), at(0, 0.85, 0.14, 0.7, 0.1, 0.44), at(0, 0.85, -0.22, 0.7, 0.95, 0.36), at(-0.36, 0, -0.02, 0.03, 1.8, 0.78), at(0.36, 0, -0.02, 0.03, 1.8, 0.78), at(0, 1.55, 0.05, 0.7, 0.22, 0.2), [0, 1.24, -0.03, 0.6, 0.46, 0.02, 'screen', '+z']]);
def('Fishtank_01', [at(0, 0, 0, 1.2, 0.72, 0.5), at(0, 0.72, 0, 1.24, 0.03, 0.54), at(0, 0.75, 0, 1.2, 0.06, 0.5), at(0, 0.81, 0, 1.2, 0.5, 0.5, 'glass'), at(0, 1.31, 0, 1.24, 0.07, 0.54)]);
def('Fish_01', [[0, 0, 0, 0.03, 0.05, 0.09], [0, 0, -0.06, 0.01, 0.06, 0.03]]);
def('Minigolf_Green_01', [span(-0.35, 0.35, 0, 0.1, -2.65, 0.05), span(-0.38, -0.35, 0, 0.14, -2.68, 0.05), span(0.35, 0.38, 0, 0.14, -2.68, 0.05), span(-0.38, 0.38, 0, 0.14, -2.68, -2.65)]);
def('Minigolf_Flag_01', [at(0, 0, 0, 0.015, 0.5, 0.015), span(0.008, 0.18, 0.37, 0.49, -0.005, 0.005)]);
def('Minigolf_Club_01', [span(-0.012, 0.012, -0.68, 0.2, -0.012, 0.012), span(-0.09, 0.02, -0.7, -0.66, -0.015, 0.015)]);
def('SwissBall_01', [[0, 0, 0, 0.62, 0.4, 0.4], [0, 0, 0, 0.4, 0.62, 0.4], [0, 0, 0, 0.4, 0.4, 0.62], [0, 0, 0, 0.52, 0.52, 0.52]]);
def('Rug_01', [at(0, 0, 0, 3.0, 0.012, 2.8)]);
def('Rug_02', [at(0, 0, 0, 1.4, 0.012, 2.4)]);
def('Rug_03', [at(0, 0, 0, 2.6, 0.012, 2.6)]);
def('Rug_04', [at(0, 0, 0, 3.2, 0.012, 2.2)]);
def('Rug_05', [at(0, 0, 0, 3.0, 0.012, 2.2)]);

// ------------------------------------------------------------------ lamps and things on the ceiling (hang down from y = 0)
const pendant = (drop, w, h) => [at(0, -0.03, 0, 0.12, 0.03, 0.12), at(0, h - drop, 0, 0.015, drop - h - 0.03, 0.015), at(0, -drop, 0, w, h, w)];
def('Light_01', pendant(0.95, 0.42, 0.16));
def('Light_02', pendant(0.85, 0.24, 0.22));
def('Light_03', pendant(0.9, 0.3, 0.3));
def('Light_04', pendant(0.95, 0.5, 0.12));
def('Light_05', [...pendant(0.85, 0.12, 0.08), at(0, -0.85, 0, 1.2, 0.08, 0.12)]);
def('Light_06', [at(0, -0.06, 0, 0.42, 0.06, 0.42)]);
def('Light_07', [at(0, -0.05, 0, 1.2, 0.05, 0.16)]);
def('Light_08 Light_Fluorescent_01', [at(0, -0.07, 0, 1.25, 0.07, 0.2)]);
const fan = (w) => [at(0, -0.25, 0, 0.04, 0.25, 0.04), at(0, -0.36, 0, 0.2, 0.12, 0.2), at(0, -0.31, 0, w, 0.015, 0.14), at(0, -0.31, 0, 0.14, 0.015, w)];
def('CeilingFan_01', fan(1.3));
def('CeilingFan_02', fan(1.1));
def('Projector_01_Ceiling', [at(0, -0.22, 0, 0.04, 0.22, 0.04), at(0, -0.34, 0, 0.32, 0.12, 0.26), at(0.08, -0.31, 0.14, 0.07, 0.06, 0.03)]);
def('Security_Camera_01', [[0, 0.02, 0.03, 0.1, 0.1, 0.06], [0, 0.03, 0.11, 0.03, 0.03, 0.12], [0, 0.04, 0.24, 0.09, 0.09, 0.2]]);
def('Security_Camera_02', [at(0, -0.04, 0, 0.16, 0.04, 0.16), at(0, -0.11, 0, 0.11, 0.07, 0.11)]);

// ------------------------------------------------------------------ standing around
def('Fan_Pedistal_01', [at(0, 0, 0, 0.4, 0.04, 0.4), at(0, 0.04, 0, 0.04, 0.96, 0.04), at(0, 0.88, 0.05, 0.42, 0.42, 0.07), at(0, 1.02, -0.05, 0.14, 0.14, 0.14)]);
def('CoatRack_01', [at(0, 0, 0, 0.42, 0.04, 0.06), at(0, 0, 0, 0.06, 0.04, 0.42), at(0, 0.04, 0, 0.045, 1.66, 0.045), at(0, 1.55, 0, 0.4, 0.03, 0.03), at(0, 1.45, 0, 0.03, 0.03, 0.4)]);
def('Janitor_Cart_01', [at(0, 0.12, 0, 0.9, 0.05, 0.46), at(0.1, 0.62, 0, 0.62, 0.04, 0.44), at(-0.34, 0.17, 0, 0.2, 0.7, 0.42), at(0.42, 0.17, 0, 0.03, 0.8, 0.44), at(0.15, 0.17, 0, 0.3, 0.26, 0.3), ...legs4(0.9, 0.46, 0.12, 0.06, 0.03)]);
def('Cart_02', [at(0, 0.16, 0, 0.55, 0.04, 0.9), at(0, 0.75, 0, 0.55, 0.04, 0.9), at(-0.25, 0.16, -0.42, 0.03, 0.8, 0.03), at(0.25, 0.16, -0.42, 0.03, 0.8, 0.03), at(-0.25, 0.16, 0.42, 0.03, 0.6, 0.03), at(0.25, 0.16, 0.42, 0.03, 0.6, 0.03), at(0, 0.93, -0.42, 0.53, 0.03, 0.03), ...legs4(0.55, 0.9, 0.16, 0.05, 0.02)]);
def('CardboardBox_Stack_01', [at(-0.22, 0, 0, 0.5, 0.38, 0.45), at(0.28, 0, 0.05, 0.42, 0.32, 0.4), at(-0.14, 0.38, 0.02, 0.42, 0.3, 0.38), at(0.3, 0.32, 0.02, 0.32, 0.24, 0.32)]);
def('Pallet_01', [-0.4, 0, 0.4].map((z) => at(0, 0, z, 1.2, 0.1, 0.1)).concat([-0.5, -0.25, 0, 0.25, 0.5].map((x) => at(x, 0.1, 0, 0.18, 0.03, 0.9))));
def('Fire_Extinguisher_01', [at(0, 0, 0, 0.16, 0.42, 0.16), at(0, 0.42, 0, 0.06, 0.08, 0.06), at(0, 0.48, 0.04, 0.04, 0.03, 0.14)]);
const bin = (w, h) => [at(0, 0, 0, w * 0.88, h * 0.94, w * 0.88), at(0, h * 0.94, 0, w, h * 0.06, w)];
def('Bin_01', bin(0.3, 0.34));
def('Bin_02', bin(0.4, 0.68));
def('Bin_03', bin(0.28, 0.42));
def('Trashbin_01', bin(0.36, 0.5));
def('Sign_Wetfloor_01', [at(0, 0, 0.06, 0.28, 0.6, 0.02), at(0, 0, -0.06, 0.28, 0.6, 0.02)]);
def('Cord_Pile_01', [at(0, 0, 0, 0.5, 0.03, 0.4)]);

// ------------------------------------------------------------------ books: rows as wide as Furniture.tsx plans for
/** Spines side by side from x0 to x1, each a little different. */
const books = (x0, x1, h, n, d = 0.2) => Array.from({ length: n }, (_, i) => {
  const w = (x1 - x0) / n, k = [1, 0.86, 0.94, 0.78, 0.9][i % 5];
  return span(x0 + i * w + 0.002, x0 + (i + 1) * w - 0.002, 0, h * k, -d / 2, d / 2 - [0, 0.02, 0.01][i % 3]);
});
const pile = (w, d, n, t = 0.04) => Array.from({ length: n }, (_, i) => at([0, 0.015, -0.01][i % 3], i * t, 0, w - (i % 2) * 0.03, t - 0.003, d - (i % 3) * 0.015));
def('Book_Group_01', books(-0.44, 0.44, 0.27, 16));
def('Book_Group_02', books(-0.48, 0.48, 0.28, 18));
def('Book_Group_03', books(-0.47, 0.47, 0.28, 15));
def('Book_Group_04', pile(0.36, 0.25, 4, 0.045));
def('Book_Group_05', books(-0.18, 0.18, 0.34, 7));
def('Book_Group_06', books(-0.02, 0.2, 0.34, 4));
def('Book_Group_07', books(-0.17, 0.17, 0.35, 6));
def('Book_Group_08', pile(0.37, 0.24, 3, 0.05));

// ------------------------------------------------------------------ small things: one or two boxes each
// "name width height depth", standing on y = 0
const SMALL = `
AirVent_01 .5 .3 .04; Air_Horn_01 .06 .17 .06; Alcohol_Bottle_01 .08 .28 .08; Alcohol_Glass_01 .07 .09 .07; Blender_01 .15 .36 .15; Bottle_01 .065 .22 .065
Book_Magazine_01 .21 .01 .28; Book_Magazine_02 .3 .02 .3; Book_Phone_01 .22 .06 .28; Book_Phone_Open_01 .42 .04 .28; Box_01 .4 .32 .32
Briefcase_01 .42 .3 .1; Briefcase_02 .44 .32 .12; Briefcase_Laptop_01 .38 .28 .08; Bucket_01 .28 .28 .28; Bucket_02 .3 .32 .3; Cake_01 .3 .16 .3
Calculator_01 .09 .02 .15; Calculator_02 .16 .04 .2; Can_Soda_01 .065 .12 .065; CardboardBox_01 .4 .3 .4; CardboardBox_02 .46 .36 .38; CardboardBox_03 .5 .3 .35; CardboardBox_04 .34 .34 .34; CardboardBox_05 .36 .26 .3
Cellotape_01 .13 .06 .05; Cellphone_01 .07 .01 .15; Cellphone_02 .075 .01 .155; ChoppingBoard_01 .4 .02 .28; ChoppingBoard_02 .34 .02 .24; Clipboard_01 .23 .015 .32
Coffee_Tray_01 .4 .03 .28; Computer_Keyboard_01 .44 .025 .14; Computer_Keyboard_02 .4 .02 .13; Computer_Mouse_01 .06 .036 .1; Computer_Mouse_02 .065 .038 .11; Computer_Mouse_03 .06 .036 .105
Computer_Mousepad_01 .26 .005 .22; Computer_Mousepad_02 .24 .005 .2; Computer_Mousepad_03 .3 .005 .25; Computer_Tower_01 .2 .44 .46; Computer_Tower_02 .19 .42 .44; Computer_Tower_Flat_01 .42 .12 .4; Computer_Tower_Modern_01 .21 .46 .46
Console_MegaCube_01 .2 .18 .2; Console_PlayBox_01 .3 .07 .24; Container_01 .12 .2 .12; Controller_01 .16 .05 .1; Controller_02 .15 .05 .1; Cord_Board_01 .3 .045 .07; Cord_Desk_01 .3 .02 .2; Cord_Desk_02 .3 .02 .2; Cord_Wall_01 .4 .3 .03
Cup_Coffee_Disposable_Closed_01 .085 .16 .085; Cup_Coffee_Disposable_Open_01 .085 .14 .085; Cup_Coffee_Disposable_Open_Full_01 .085 .14 .085; Cup_Coffee_Disposable_Open_Mellow_01 .085 .15 .085; Cup_Coffee_Disposable_Cap_01 .088 .018 .088
Cup_Lid_01 .09 .015 .09; Cup_Paper_01 .075 .1 .075; Cup_Pens_01 .09 .17 .09; Cup_Red_01 .09 .12 .09; Cup_Saucer_03 .15 .02 .15; Cup_Styrofoam_01 .08 .11 .08; DeskToy_Orbiter_01 .14 .18 .14
Dishes_01 .24 .025 .24; Dishes_02 .2 .025 .2; Dishes_03 .22 .1 .22; Dishes_04 .16 .12 .16; Donut_Box_01 .34 .07 .26; Donut_Choc_01 .1 .04 .1; Donut_Cream_01 .1 .04 .1; Donut_01 .1 .04 .1; Donut_Pink_01 .1 .04 .1; Donut_Pink_02 .1 .04 .1
EnergyDrink_01 .055 .165 .055; Eraser_01 .05 .015 .025; Eraser_02 .14 .04 .05; Eraser_03 .06 .02 .03; Fan_Desk_01 .24 .32 .16; Fan_USB_01 .13 .17 .09; FaxMachine_01 .36 .16 .3; Flash_Drive_01 .02 .01 .06; Flash_Drive_02 .02 .01 .06; FloppyDisk_01 .09 .004 .09
FolderTray_01 .27 .2 .34; FolderTray_02 .27 .13 .34; FolderTray_03 .27 .07 .34; FolderTray_04 .27 .26 .34; Folder_Holder_01 .3 .3 .25; Folder_Holder_02 .24 .3 .25; Folder_Holder_03 .09 .32 .26; Folder_Holder_04 .1 .31 .26
Folder_Manila_01 .24 .012 .31; Folder_Manila_02 .24 .02 .31; Folder_Manila_03 .24 .025 .31; Folder_Manila_04 .24 .03 .31; Folder_PVC_01 .24 .03 .31; Folder_PVC_02 .26 .07 .31; FootRest_01 .42 .1 .3
GraphicsTablet_01 .34 .015 .24; GraphicsTablet_02 .28 .012 .2; GraphicsTablet_03 .44 .02 .3; Guillotine_01 .42 .07 .34; Guillotine_02 .36 .06 .3; HDD_01 .1 .026 .145; HDD_Dock_01 .13 .1 .08; HDD_USB_01 .08 .015 .11; HDD_USB_02 .08 .016 .12; HDD_USB_03 .12 .04 .18
Headphones_01 .17 .07 .19; Headphones_02 .18 .07 .2; Headset_01 .17 .07 .19; Headset_02 .18 .07 .2; HolePunch_01 .12 .07 .12; ID_Card_01 .055 .004 .086; Inhaler_01 .035 .08 .05; JellyStapler_01 .2 .1 .14; Jellybeans_01 .18 .26 .18; Joystick_01 .14 .16 .14; Joystick_02 .13 .13 .16
Kettle_01_Base_01 .18 .02 .18; Knife_Holder_01 .12 .3 .18; Lunchbox_01 .26 .2 .14; Lunchbox_Plastic_01 .22 .07 .15; Microphone_01 .12 .24 .12; Milk_01 .09 .24 .09; Milk_Claimed_01 .09 .24 .09; Mints_01 .06 .02 .09
Modem_01 .24 .05 .16; Modem_02 .28 .06 .2; Modem_03 .2 .18 .06; Modem_04 .26 .04 .18; NamePlate_01 .28 .06 .06; Napkins_01 .16 .05 .16; Napkins_02 .12 .1 .1; NetCable_01 .2 .02 .2; NetCable_02 .3 .02 .3; NetCable_03 .2 .02 .2
NotePad_01 .15 .012 .21; NotePad_02 .13 .012 .2; PaperRoll_01 .12 .26 .12; PaperShredder_01 .34 .5 .24; PaperTray_01_Empty_01 .26 .07 .34; PaperTray_01_Full_01 .26 .1 .34
Paper_01 .21 .003 .297; Paper_02 .21 .003 .297; Paper_03 .21 .003 .297; Paper_04 .21 .003 .297; Paper_05 .21 .003 .297; Paper_06 .21 .003 .297; Paper_Pile_01 .23 .09 .31; Paper_Pile_02 .23 .06 .31; Paper_Pile_03 .24 .12 .31; Paper_Plane_01 .16 .04 .24
Papers_01 .4 .01 .36; Papers_02 .6 .01 .5; Papers_03 .42 .012 .36; Party_Hat_01 .14 .2 .14; Party_Hat_02 .14 .2 .14; Party_Hat_03 .14 .2 .14; PencilCup_01 .09 .18 .09; Pencil_Sharpener_01 .03 .025 .04; Pencil_Sharpener_02 .08 .11 .12
Photo_01 .2 .26 .05; Photo_02 .26 .2 .05; Photo_03 .18 .23 .05; Photo_04 .24 .18 .05; Photo_05 .23 .25 .05; Photo_06 .16 .21 .05; Pills_01 .05 .09 .05; Pills_02 .055 .1 .055; Printer_3D_01 .42 .46 .4; Printer_3D_Toy_01 .1 .18 .1; Printer_Mini_01 .3 .16 .24
Projector_01 .34 .12 .26; Projector_01_Angled .34 .16 .27; Projector_02 .3 .1 .24; PuzzleCube_01 .06 .06 .06; Radio_01 .24 .15 .08; Radio_02 .62 .25 .16; Ruler_01 .3 .004 .035; SD_Card_01 .024 .003 .032; Sandwich_01 .14 .07 .12; Sandwich_02 .15 .08 .12; Scissors_01 .08 .012 .2; Scissors_02 .08 .012 .18
Server_Node_01 .46 .1 .5; Server_Node_02 .46 .14 .5; Server_Node_03 .46 .2 .5; Socket_Floor_01 .14 .012 .14; Spaceship_01 .22 .2 .18; Speaker_Bluetooth_01 .18 .07 .07; Speaker_Bluetooth_02 .36 .13 .12; Speaker_Computer_01 .1 .19 .12; SprayBottle_01 .08 .26 .06; Stapler_01 .05 .06 .16
Toast_01 .11 .018 .11; Toast_02 .11 .018 .11; Toast_03 .11 .03 .11; Toaster_01 .3 .2 .18; Toaster_02 .4 .2 .18; VCR_01 .42 .1 .3; VHS_Tape_01 .19 .025 .1; Webcam_01 .1 .06 .05; Webcam_02 .06 .09 .06
Xmas_Present_01 .4 .31 .4; Xmas_Present_02 .3 .24 .3; Xmas_Present_03 .36 .26 .3; Xmas_Present_04 .26 .34 .26; Xmas_Present_05 .24 .16 .24; Microwave_01 .5 .3 .38; Kettle_01 .17 .25 .19; Calender_01 .26 .34 .01; Jukebox_01 .9 1.5 .6; LampPost_01 .16 3 .16
Bin_Rubbish_01 .3 .38 .3; Rubbish_01 .4 .08 .4; Mop_01 .3 1.3 .12; Vacuum_01 .35 .4 .5; Snack_01 .16 .05 .2; Snack_02 .14 .04 .18; Snack_03 .16 .05 .2; Snack_04 .05 .025 .15; Snack_05 .16 .05 .2; Snack_06 .05 .025 .15; Snack_07 .05 .025 .14; Snack_08 .16 .22 .07; Snack_09 .05 .025 .14
Snack_10 .05 .025 .14; Snack_11 .06 .02 .15; Snack_12 .06 .02 .15; Snack_13 .1 .04 .1; Snack_14 .16 .22 .07; Snack_15 .1 .04 .1; Snack_16 .07 .11 .07; Snack_17 .07 .11 .07; Snack_18 .08 .14 .05`;
// hung on a wall: the back is at z = 0, y = 0 is the middle
const ON_WALL = `
AirVent_Wall_01 .55 .32 .04; Aircon_01 .95 .3 .22; Card_Scanner_01 .09 .14 .04; Card_Scanner_02 .09 .15 .04; Certificate_01 .38 .3 .025; Child_Art_01 .21 .29 .006; Clock_01 .34 .34 .04; Clock_02 .4 .4 .05
Elevator_Button_01 .1 .24 .02; Elevator_Button_02 .1 .24 .02; Emergency_Axe_01 .3 .7 .12; FireAlarm_Switch_01 .13 .13 .05; Fire_Detector_01 .13 .13 .05; HandDryer_02 .26 .3 .2; Keypad_01 .1 .15 .035; Knife_Holder_02 .4 .05 .03; PaperTowel_Dispenser_01 .3 .36 .24
Poster_01 .6 .9 .012; Poster_02 .7 .95 .012; Poster_03 .8 .6 .03; Poster_04 .6 .85 .012; Poster_Stocks_01 1.3 .8 .03; Sign_Director_01 .8 .18 .03; Sign_Exit_01 .42 .2 .06; Sign_Kitchen_01 .8 .18 .03; Sign_Manager_01 .8 .18 .03; Sign_HR_Dep_01 .8 .18 .03; Sign_Sales_01 .8 .18 .03
Sign_OutofOrder_01 .26 .18 .006; Sign_Toilets_01 .5 .25 .03; Sign_Toilets_02 .3 .3 .03; Sign_Toilets_Disabled_01 .2 .2 .02; Sign_Toilets_Female_01 .24 .24 .02; Sign_Toilets_Male_01 .24 .24 .02; Soap_Dispenser_01 .1 .2 .1; Socket_Switch_01 .08 .12 .015; Socket_Wall_02 .14 .08 .015; Socket_Wall_01 .08 .08 .015
Toilet_Paper_01 .13 .13 .12; Toilet_Paper_02 .13 .13 .12; Wall_Electronics_01 .5 .7 .12; Note_01 .075 .075 .003; Note_02 .075 .075 .003; Note_03 .075 .075 .003; Note_04 .1 .075 .003; Note_05 .075 .1 .003; Note_06 .075 .075 .003; Note_07 .1 .075 .003`;
// hung on a wall with the lower edge at y = 0
const WALL_BASE = 'WallDressing_01 1.4 1 .03; WallDressing_02 1.5 1.1 .04; WallDressing_03 1.2 1 .03; WallDressing_04 1.4 1.1 .04; WallDressing_Clean_01 1.6 1.1 .04; Employee_Wall_01 1.4 1.1 .04; Neon_Cactus_01 .4 .7 .06';
// centered on their own middle (tilted or hung by the scene)
const CENTERED = `
Balloon_01 .26 .32 .26; Balloon_02 .26 .32 .26; Broom_01 .3 1.05 .06; Mop_02 .3 1.7 .1; Cd_01 .12 .004 .12; Dvd_01 .12 .004 .12; Pen_01 .012 .012 .14; Pen_02 .012 .14 .012; Pen_03 .012 .14 .012; Pen_04 .012 .14 .012; Pen_05 .012 .14 .012; Pen_06 .012 .14 .012; Pencil_01 .01 .01 .17; Pencil_02 .01 .17 .01
PoolBall_01 .057 .057 .057; PoolBall_02 .057 .057 .057; PoolBall_03 .057 .057 .057; PoolBall_04 .057 .057 .057; Minigolf_Ball_01 .043 .043 .043; TableFootball_Ball_01 .035 .035 .035; Prank_Cushion_01 .3 .04 .3
SM_Wep_ToyGun_Rifle_01 .06 .22 .8; SM_Wep_ToyGun_SMG_01 .06 .22 .45; SM_Wep_ToyGun_Shotgun_01 .06 .18 .75; SM_Wep_ToyGun_OneShot_01 .05 .16 .25`;
// hanging down from y = 0
const HANGING = 'Bunting_01 2.4 .2 .02; Bunting_02 2.4 .2 .02; Bunting_03 2.4 .2 .02; Streamer_01 .3 .5 .3; Streamer_02 .3 .5 .3; Sprinkler .07 .06 .07';
const rows = (text, make) => { for (const row of text.trim().split(/;\s*|\n/)) { const [name, ...n] = row.trim().split(/\s+/); def(name, make(...n.map(Number))); } };
rows(SMALL, (w, h, d) => [at(0, 0, 0, w, h, d)]);
rows(ON_WALL, (w, h, d) => [span(-w / 2, w / 2, -h / 2, h / 2, 0, d)]);
rows(WALL_BASE, (w, h, d) => [span(-w / 2, w / 2, 0, h, 0, d)]);
rows(CENTERED, (w, h, d) => [[0, 0, 0, w, h, d]]);
rows(HANGING, (w, h, d) => [at(0, -h, 0, w, h, d)]);
const mug = (w, h) => [at(0, 0, 0, w, h, w), at(w / 2 + 0.015, h * 0.25, 0, 0.03, h * 0.5, 0.012)];
def('Cup_01', mug(0.085, 0.095));
def('Cup_02', mug(0.08, 0.1));
def('Cup_03', mug(0.09, 0.09));
def('Cup_Boss_01', mug(0.095, 0.11));
def('CoffeeMachine_Dripper_01_Pot_01', move(mug(0.14, 0.15), 0, 0.04, 0));
def('Coffee_Tray_01_Full', [at(0, 0, 0, 0.34, 0.03, 0.24), ...[[-0.09, -0.06], [0.09, -0.06], [-0.09, 0.06], [0.09, 0.06]].map(([x, z]) => at(x, 0.03, z, 0.085, 0.13, 0.085))]);

// ------------------------------------------------------------------ cable trays and ducts (run from x = 0 toward -x)
const tray = (x0, x1) => [span(x0, x1, 0, 0.015, -0.15, 0.15), span(x0, x1, 0, 0.07, -0.15, -0.135), span(x0, x1, 0, 0.07, 0.135, 0.15)];
def('CableTray_01_Long', tray(-3, 0));
def('CableTray_01_Short', tray(-2, 0));
def('CableTray_01_ShortHalf', tray(-1, 0));
def('CableTray_01_Cross CableTray_01_Tee CableTray_01_Curve_Reverse', [span(-0.6, 0, 0, 0.05, -0.3, 0.3)]);
def('CableTray_01_Cable_End_01', [span(-0.12, 0, -0.4, 0.05, -0.12, 0.12)]);
def('Ducting_01_Long', [span(-3, 0, 0, 0.35, -0.2, 0.2)]);
def('Ducting_01_Short_Vent', [span(-1, 0, 0, 0.35, -0.2, 0.2), span(-0.8, -0.2, -0.03, 0, -0.14, 0.14)]);

const names = Object.keys(out).sort();
fs.writeFileSync(OUT, `{\n${names.map((n) => `${JSON.stringify(n)}:${JSON.stringify(out[n])}`).join(',\n')}\n}\n`);
console.log(`✓ ${names.length} shapes → ${path.relative(process.cwd(), OUT)}`);
