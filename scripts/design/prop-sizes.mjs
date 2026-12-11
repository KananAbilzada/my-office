#!/usr/bin/env node
// Prop sizes for the "demo" design: when the Synty POLYGON Office props (office_props.gltf) are not installed,
// <Prop> (premium-app/src/scene/assets.tsx) draws simple boxes instead. This script measures the real props once
// and writes only metadata — box sizes and positions, no meshes, textures or other Synty content — to
// designs/demo/prop-sizes.json.
//
// Rerun (needs the Synty pack converted to glTF; no npm dependencies):
//   node scripts/design/prop-sizes.mjs [path/to/office_props.gltf]
// Default input: designs/synty/models/office_props.gltf (the .bin next to it is read too).
//
// Output, one entry per named node ("SM_Prop_Desk_04", "SM_Bld_Wall_Blank_Door_01", ...), meters rounded to mm,
// in the same space <Prop> puts the clone in (the node's own transform, plus its parent's for child nodes):
//   size, center   bounding box of the node and everything under it
//   parts          up to MAX_PARTS boxes (walls: up to MAX_WALL_PARTS around their door / window openings) [cx, cy, cz, sx, sy, sz, kind?, facing?] — the node's own mesh split into
//                  its separate pieces (desk top, legs, door frame sides...). kind: none = solid, "glass", "screen";
//                  screens also carry the side they face ("+z", "-x", ...).
//   kids           child nodes (drawn from their own entries, so <Prop hide={[...]}> can leave them out)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = path.resolve(process.argv[2] ?? path.join(ROOT, 'designs/synty/models/office_props.gltf'));
const OUT = path.join(ROOT, 'designs/demo/prop-sizes.json');
const MAX_PARTS = 12;
const MAX_WALL_PARTS = 20;

const gltf = JSON.parse(fs.readFileSync(SRC, 'utf8'));
const bin = fs.readFileSync(path.join(path.dirname(SRC), gltf.buffers[0].uri));

// ---------------------------------------------------------------- 4x4 column-major matrices (glTF / three.js layout)
const mul = (a, b) => {
  const o = new Array(16).fill(0);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) o[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return o;
};
const I = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function local(n) {
  if (n.matrix) return n.matrix;
  const [x, y, z, w] = n.rotation ?? [0, 0, 0, 1];
  const [sx, sy, sz] = n.scale ?? [1, 1, 1];
  const [tx, ty, tz] = n.translation ?? [0, 0, 0];
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    tx, ty, tz, 1,
  ];
}
const apply = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];
const applyDir = (m, x, y, z) => [m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z];

// The scene's root nodes sit directly in the loaded scene, so a node's world matrix is the space <Prop> draws it in.
const world = new Array(gltf.nodes.length);
const parent = new Array(gltf.nodes.length).fill(-1);
gltf.nodes.forEach((n, i) => (n.children ?? []).forEach((c) => { parent[c] = i; }));
const worldOf = (i) => world[i] ?? (world[i] = parent[i] < 0 ? local(gltf.nodes[i]) : mul(worldOf(parent[i]), local(gltf.nodes[i])));

// ---------------------------------------------------------------- accessors
const SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const COMPS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
function read(ai) {
  const a = gltf.accessors[ai];
  const bv = gltf.bufferViews[a.bufferView];
  const n = COMPS[a.type], sz = SIZE[a.componentType];
  const stride = bv.byteStride ?? n * sz;
  const base = (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
  const out = new Float64Array(a.count * n);
  for (let i = 0; i < a.count; i++) for (let j = 0; j < n; j++) {
    const o = base + i * stride + j * sz;
    out[i * n + j] = a.componentType === 5126 ? bin.readFloatLE(o) : a.componentType === 5125 ? bin.readUInt32LE(o)
      : a.componentType === 5123 ? bin.readUInt16LE(o) : a.componentType === 5121 ? bin.readUInt8(o) : 0;
  }
  return out;
}

// ---------------------------------------------------------------- one primitive -> its separate pieces (welded by position)
function pieces(prim, m) {
  const pos = read(prim.attributes.POSITION);
  const nrm = prim.attributes.NORMAL != null ? read(prim.attributes.NORMAL) : null;
  const count = pos.length / 3;
  const idx = prim.indices != null ? read(prim.indices) : Float64Array.from({ length: count }, (_, i) => i);
  // weld vertices that share a position (UV seams split them), then union the corners of every triangle
  const key = new Map(), weld = new Int32Array(count);
  for (let i = 0; i < count; i++) {
    const k = `${Math.round(pos[i * 3] * 100)},${Math.round(pos[i * 3 + 1] * 100)},${Math.round(pos[i * 3 + 2] * 100)}`;
    let w = key.get(k);
    if (w === undefined) key.set(k, (w = key.size));
    weld[i] = w;
  }
  const up = Int32Array.from({ length: key.size }, (_, i) => i);
  const find = (x) => { while (up[x] !== x) x = up[x] = up[up[x]]; return x; };
  for (let t = 0; t + 2 < idx.length; t += 3) {
    const a = find(weld[idx[t]]), b = find(weld[idx[t + 1]]), c = find(weld[idx[t + 2]]);
    up[b] = a; up[find(c)] = a;
  }
  const boxes = new Map();
  const world = new Array(count);
  for (let i = 0; i < count; i++) {
    const r = find(weld[i]);
    let b = boxes.get(r);
    if (!b) boxes.set(r, (b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], n: [0, 0, 0], tris: [] }));
    const p = (world[i] = apply(m, pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]));
    for (let j = 0; j < 3; j++) { b.min[j] = Math.min(b.min[j], p[j]); b.max[j] = Math.max(b.max[j], p[j]); }
    if (nrm) { const d = applyDir(m, nrm[i * 3], nrm[i * 3 + 1], nrm[i * 3 + 2]); for (let j = 0; j < 3; j++) b.n[j] += d[j]; }
  }
  for (let t = 0; t + 2 < idx.length; t += 3) boxes.get(find(weld[idx[t]])).tris.push([world[idx[t]], world[idx[t + 1]], world[idx[t + 2]]]);
  return [...boxes.values()].flatMap(panel);
}

/**
 * A wall-like piece (upright, thin, at least 0.8 m both other ways) is one connected mesh even with a door or window
 * cut out of it, so its box would close the hole. Draw its big faces into a 5 cm grid instead and cover the
 * filled cells with as few rectangles as possible: the wall around the opening.
 */
const CELL = 0.05;
function panel(b) {
  const d = b.max.map((v, j) => v - b.min[j]);
  const t = [0, 1, 2].reduce((a, c) => (d[c] < d[a] ? c : a), 0);
  const [u, v] = [0, 1, 2].filter((j) => j !== t);
  if (t === 1 || d[t] > 0.3 || d[u] < 0.8 || d[v] < 0.8) return [b];
  const W = Math.ceil(d[u] / CELL - 0.01), H = Math.ceil(d[v] / CELL - 0.01);
  const grid = new Uint8Array(W * H);
  for (const [p0, p1, p2] of b.tris) {
    // faces turned along the thin axis only (front and back), not the jambs and edges
    const e1 = [0, 1, 2].map((j) => p1[j] - p0[j]), e2 = [0, 1, 2].map((j) => p2[j] - p0[j]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const len = Math.hypot(...n);
    if (!len || Math.abs(n[t]) / len < 0.7) continue;
    const P = [p0, p1, p2].map((p) => [(p[u] - b.min[u]) / CELL, (p[v] - b.min[v]) / CELL]);
    const area = (a, c, q) => (c[0] - a[0]) * (q[1] - a[1]) - (c[1] - a[1]) * (q[0] - a[0]);
    const A = area(P[0], P[1], P[2]);
    if (!A) continue;
    const x0 = Math.max(0, Math.floor(Math.min(P[0][0], P[1][0], P[2][0]))), x1 = Math.min(W - 1, Math.ceil(Math.max(P[0][0], P[1][0], P[2][0])));
    const y0 = Math.max(0, Math.floor(Math.min(P[0][1], P[1][1], P[2][1]))), y1 = Math.min(H - 1, Math.ceil(Math.max(P[0][1], P[1][1], P[2][1])));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const q = [x + 0.5, y + 0.5];
      const w0 = area(P[1], P[2], q) / A, w1 = area(P[2], P[0], q) / A, w2 = area(P[0], P[1], q) / A;
      if (w0 >= -1e-6 && w1 >= -1e-6 && w2 >= -1e-6) grid[y * W + x] = 1;
    }
  }
  const rects = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (grid[y * W + x] !== 1) continue;
    let w = 1;
    while (x + w < W && grid[y * W + x + w] === 1) w++;
    let h = 1;
    while (y + h < H && grid.subarray((y + h) * W + x, (y + h) * W + x + w).every((c) => c === 1)) h++;
    for (let yy = y; yy < y + h; yy++) grid.fill(2, yy * W + x, yy * W + x + w);
    const min = [...b.min], max = [...b.max];
    min[u] = b.min[u] + x * CELL; max[u] = Math.min(b.max[u], b.min[u] + (x + w) * CELL);
    min[v] = b.min[v] + y * CELL; max[v] = Math.min(b.max[v], b.min[v] + (y + h) * CELL);
    rects.push({ min, max, n: b.n });
  }
  // nothing faced the thin axis, it is all one block, or too ragged to be a wall: keep the plain box
  return rects.length > 1 && rects.length <= MAX_WALL_PARTS ? rects.map((r) => ({ ...r, wall: true })) : [b];
}

const vol = (b) => b.max.reduce((v, x, j) => v * Math.max(x - b.min[j], 0.02), 1);
const inside = (a, b, e = 0.01) => a.min.every((v, j) => v >= b.min[j] - e) && a.max.every((v, j) => v <= b.max[j] + e);
const union = (a, b) => ({ min: a.min.map((v, j) => Math.min(v, b.min[j])), max: a.max.map((v, j) => Math.max(v, b.max[j])), n: a.n.map((v, j) => v + b.n[j]), kind: a.kind });
const gap = (a, b) => Math.max(0, ...a.min.map((v, j) => Math.max(v - b.max[j], b.min[j] - a.max[j])));
const mm = (v) => Math.round(v * 1000) / 1000;

/** The node's own pieces: drop the ones inside others, then merge the closest small ones until MAX_PARTS are left. */
function nodeParts(i) {
  const node = gltf.nodes[i];
  if (node.mesh == null) return [];
  const m = worldOf(i);
  let list = [];
  for (const prim of gltf.meshes[node.mesh].primitives) {
    const mat = gltf.materials[prim.material]?.name ?? '';
    const kind = mat === 'Glass' ? 'glass' : mat === 'Screen' ? 'screen' : '';
    for (const b of pieces(prim, m)) list.push({ ...b, kind });
  }
  // a screen is one panel per primitive: keep it whole
  const screens = list.filter((b) => b.kind === 'screen');
  list = list.filter((b) => b.kind !== 'screen');
  if (screens.length) list.push(screens.reduce(union));
  list.sort((a, b) => vol(b) - vol(a));
  list = list.filter((b, k) => !list.some((o, j) => j < k && o.kind === b.kind && inside(b, o)));
  // the pieces of a wall stay as they are (they only tile it); the rest is capped
  const walls = list.filter((b) => b.wall);
  list = list.filter((b) => !b.wall);
  while (list.length > MAX_PARTS) {
    // merge the smallest piece into its nearest neighbour of the same kind (or just drop it)
    const s = list.pop();
    let best = -1, bestGap = Infinity;
    list.forEach((o, j) => { if (o.kind === s.kind) { const g = gap(s, o); if (g < bestGap) { bestGap = g; best = j; } } });
    if (best >= 0 && bestGap < 0.05) list[best] = union(list[best], s);
    list.sort((a, b) => vol(b) - vol(a));
  }
  return [...walls, ...list].map((b) => {
    const out = [...b.min.map((v, j) => mm((v + b.max[j]) / 2)), ...b.min.map((v, j) => mm(b.max[j] - v))];
    if (b.kind) out.push(b.kind);
    if (b.kind === 'screen') {
      const j = [0, 1, 2].reduce((a, c) => (Math.abs(b.n[c]) > Math.abs(b.n[a]) ? c : a), 0);
      out.push(`${b.n[j] < 0 ? '-' : '+'}${'xyz'[j]}`);
    }
    return out;
  });
}

const out = {};
const totalBox = (i) => {
  const ps = nodeParts(i).map((p) => ({ min: [0, 1, 2].map((j) => p[j] - p[j + 3] / 2), max: [0, 1, 2].map((j) => p[j] + p[j + 3] / 2) }));
  for (const c of gltf.nodes[i].children ?? []) { const t = totalBox(c); if (t) ps.push(t); }
  return ps.length ? ps.reduce((a, b) => ({ min: a.min.map((v, j) => Math.min(v, b.min[j])), max: a.max.map((v, j) => Math.max(v, b.max[j])) })) : null;
};
gltf.nodes.forEach((n, i) => {
  if (!n.name) return;
  const t = totalBox(i);
  if (!t) return;
  const e = { size: t.min.map((v, j) => mm(t.max[j] - v)), center: t.min.map((v, j) => mm((v + t.max[j]) / 2)) };
  const parts = nodeParts(i);
  if (parts.length) e.parts = parts;
  const kids = (n.children ?? []).map((c) => gltf.nodes[c].name).filter(Boolean);
  if (kids.length) e.kids = kids;
  out[n.name] = e;
});

// one entry per line: small diffs, readable
const lines = Object.keys(out).sort().map((k) => `${JSON.stringify(k)}:${JSON.stringify(out[k])}`);
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, `{\n${lines.join(',\n')}\n}\n`);
console.log(`${Object.keys(out).length} props -> ${path.relative(ROOT, OUT)} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
