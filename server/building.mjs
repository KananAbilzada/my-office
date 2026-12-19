// Builds one building from all the projects:
//
//   ┌────────┬────────────┬────────┬────────────┐
//   │  Boss  │  Studio    │  Boss  │   Shop     │   ← each project: Boss's office + team room
//   └──╴╶────┴────╴╶──────┴──╴╶────┴────╴╶──────┘
//                    corridor
//   ┌──────╴╶──────┬──────╴╶──────┬──────╴╶──────┐
//   │  Rest room   │ Meeting room │   Kitchen    │   ← shared rooms
//   └──────────────┴──────────────┴──────────────┘
//
// The result is in the format web/office.js understands (rooms, furniture, people).
// People's keys look like "<project>:<agent>", e.g. "demo:frontend".
import fs from 'node:fs';
import path from 'node:path';
import { listProjects, projectFile, projectDir, readLinks, ROOT } from './lib.mjs';

// office.json (in the My Office folder): the office name and general settings
export function officeSettings() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'office.json'), 'utf8')); } catch { return {}; }
}

const ROOM_COLORS = ['#d3dbe3', '#e6d6bf', '#d6dfd0', '#e9d4cb', '#ddd5ea', '#d7e6e4'];
const PER_ROW = 4;  // max desks in one row
const DESK = 4;     // distance between desks (m)
const CABINET = 6;  // width of the Boss's office (m)

export function loadProjects() {
  const links = readLinks();
  return listProjects().map((id) => {
    try {
      const cfg = JSON.parse(fs.readFileSync(projectFile(id), 'utf8'));
      return { ...cfg, id, path: path.resolve(links[id] ?? projectDir(id)) };
    } catch (e) {
      return { id, error: `projects/${id}/project.json could not be read: ${e.message}` };
    }
  });
}

export function composeBuilding(projects) {
  const ok = projects.filter((p) => !p.error);
  const specs = ok.map((p) => {
    const all = p.people ?? [];
    const main = all.find((x) => x.agent === 'main');
    // the whole office has one Boss: name from office.json → "bossName" (else "main" in project.json)
    const lead = main && officeSettings().bossName ? { ...main, name: officeSettings().bossName } : main;
    const team = all.filter((x) => x.agent !== 'main');
    const cols = Math.min(Math.max(1, team.length), PER_ROW);
    return { p, lead, team, cols, rows: Math.max(1, Math.ceil(team.length / PER_ROW)), w: Math.max(9, cols * DESK + 2) };
  });

  const topD = Math.max(7, 4 + Math.max(1, ...specs.map((s) => s.rows)) * 3);
  const sumW = specs.reduce((a, s) => a + CABINET + s.w, 0);
  const W = Math.max(sumW, 27);
  const extra = specs.length ? (W - sumW) / specs.length : 0;

  const rooms = [];
  const furniture = [];
  const people = [];

  let x = 0;
  specs.forEach((s, i) => {
    const roomName = s.p.room ?? s.p.id;
    const add = (person, desk) => {
      const key = `${s.p.id}:${person.agent}`;
      furniture.push({ type: 'desk', ...desk, owner: key });
      people.push({ ...person, key, project: s.p.id, roomName });
    };

    // Boss's office
    rooms.push({ id: `m-${s.p.id}`, name: 'Boss', x, z: 0, w: CABINET, d: topD, door: 's', color: '#e6d6bf' });
    if (s.lead) add(s.lead, { x: x + CABINET / 2, z: 3 });
    furniture.push(
      { type: 'bookshelf', x: x + CABINET / 2, z: 0.4 }, { type: 'plant', x: x + 0.8, z: topD - 0.8 },
      // decor (Synty look only)
      { type: 'rug', model: 'SM_Prop_Rug_03', x: x + CABINET / 2, z: 3.4, rot: 90, s: 1.4 },
      { type: 'item', model: 'SM_Prop_Couch_05', x: x + CABINET - 0.9, z: topD - 1.2, rot: -135 },
      { type: 'item', model: 'SM_Prop_Plant_07', x: x + CABINET - 0.9, z: 0.9, s: 0.7 },
    );
    x += CABINET;

    // team room
    const w = s.w + extra;
    rooms.push({ id: `p-${s.p.id}`, name: roomName, x, z: 0, w, d: topD, door: 's', color: s.p.color ?? ROOM_COLORS[i % ROOM_COLORS.length] });
    const x0 = x + (w - s.cols * DESK) / 2 + DESK / 2;
    s.team.forEach((person, j) => add(person, { x: x0 + (j % PER_ROW) * DESK, z: 2.8 + Math.floor(j / PER_ROW) * 3 }));
    furniture.push(
      { type: 'plant', x: x + 0.8, z: 0.8 }, { type: 'plant', x: x + w - 0.8, z: topD - 0.8 },
      { type: 'item', model: 'SM_Prop_WaterCooler_01', x: x + w - 0.6, z: 0.6 },
      { type: 'item', model: 'SM_Prop_Cabinets_01', x: x + 0.45, z: topD - 2.4, rot: 90 },
      { type: 'item', model: 'SM_Prop_Printer_01', x: x + 0.45, z: topD - 2.4, y: 1.51, rot: 90, s: 0.45 },
      { type: 'item', model: 'SM_Prop_Bin_01', x: x + 0.5, z: topD - 0.6, s: 0.8 },
    );
    x += w;
  });

  // shared rooms
  const bz = topD + 4;
  const kitchenW = W - 19;
  rooms.push(
    { id: 'lounge', name: 'Rest room', type: 'lounge', x: 0, z: bz, w: 10, d: 7, door: 'n', color: '#e3cfc3' },
    { id: 'meeting', name: 'Meeting room', x: 10, z: bz, w: 9, d: 7, door: 'n', color: '#ddd5c2' },
    { id: 'kitchen', name: 'Kitchen', x: 19, z: bz, w: kitchenW, d: 7, door: 'n', color: '#d6dfd0' },
  );
  furniture.push(
    { type: 'sofa', x: 5, z: bz + 5.9 },
    { type: 'sofa', x: 0.9, z: bz + 3.6, rot: -90 },
    { type: 'coffeeTable', x: 4.6, z: bz + 4.2 },
    { type: 'plant', x: 9.2, z: bz + 6.2 },
    { type: 'meetingTable', x: 14.5, z: bz + 3.8 },
    { type: 'whiteboard', x: 14.5, z: bz + 6.85, rot: 180 },
    { type: 'coffeeMachine', x: 19 + kitchenW / 2, z: bz + 6.6 },
    { type: 'fridge', x: W - 0.7, z: bz + 6.5 },
    { type: 'table', x: 19 + kitchenW / 2 - 1.8, z: bz + 3.2 },
    { type: 'table', x: 19 + kitchenW / 2 + 1.8, z: bz + 3.2 },
    // decor (Synty look only)
    { type: 'item', model: 'SM_Prop_PoolTable_01', x: 8.1, z: bz + 3.3, rot: 90, s: 0.85 },
    { type: 'item', model: 'SM_Prop_ArcadeMachine_01', x: 0.8, z: bz + 0.9, rot: 45 },
    { type: 'item', model: 'SM_Prop_Chair_BeanBag_01', x: 2.4, z: bz + 1.3, rot: 15 },
    { type: 'item', model: 'SM_Prop_Chair_BeanBag_02', x: 3.4, z: bz + 1.1, rot: -20 },
    { type: 'item', model: 'SM_Prop_Rolling_TV_01', x: 11.0, z: bz + 6.3, rot: 125 },
    { type: 'item', model: 'SM_Prop_WaterCooler_01', x: 18.4, z: bz + 0.6 },
    { type: 'plant', x: 18.4, z: bz + 6.3 },
    { type: 'item', model: 'SM_Prop_WaterCooler_01', x: 19.6, z: bz + 6.5, rot: 180 },
    { type: 'item', model: 'SM_Prop_Bin_01', x: W - 1.6, z: bz + 6.6, s: 0.8 },
  );

  return {
    name: officeSettings().name ?? 'Office',
    // name: office.json → "bossName" (shown in the UI)
    bossName: officeSettings().bossName ?? null,
    // in the premium office, the team rooms the Workspace is split into (left to right); a project's room is found by the "room" name in project.json
    teamRooms: officeSettings().rooms ?? ok.map((p) => p.room ?? p.id),
    size: { w: W, d: bz + 7 },
    rooms,
    furniture,
    people,
    projects: ok.map((p) => ({ id: p.id, room: p.room ?? p.id, ...(p.portal?.dir ? { portal: p.portal.title ?? 'Portal' } : {}) })),
    errors: projects.filter((p) => p.error).map((p) => p.error),
  };
}
