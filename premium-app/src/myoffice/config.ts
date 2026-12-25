// My Office: the building's people and project rooms come from the My Office server (/config),
// which reads projects/<id>/project.json. boot() in main.tsx loads it before any 3D module is imported,
// so layout.ts, types.ts and agents.ts can build their tables from it at import time.

export interface OfficePerson {
  key: string;        // "<project>:<agent>", e.g. "demo:frontend"; this is the AgentId everywhere in the app
  agent: string;      // "main" for the project's lead (Boss), otherwise the sub-agent name
  project: string;
  name: string;
  role: string;
  color: string;
  model?: string;     // Synty character without the SK_Chr_ prefix, e.g. "Developer_Female_01"
  variant?: string;
  roomName: string;
  row?: number;       // project.json "row": which desk row in the team room (1 = front, toward the north wall)
  teamLead?: boolean; // project.json "teamLead": sits alone by the flip-chart on the east wall; the team sits in a line, backs to the whiteboard
}
export interface OfficeProject { id: string; room: string }
export interface OfficeConfig { name: string; rooms: string[]; people: OfficePerson[]; projects: OfficeProject[]; design?: DesignInfo }
/** Active design pack (server: designs/<name>/models). props/characters missing → simple built-in shapes are drawn. */
export interface DesignInfo { name: string; props: boolean; anims: boolean; characters: string[] }
export const design = (): DesignInfo => globalThis.__MY_OFFICE__?.design ?? { name: 'demo', props: false, anims: false, characters: [] };

declare global { var __MY_OFFICE__: OfficeConfig | undefined }

/** What the building is made of; the page reloads only when this changes (not on every file touch in projects/). */
export const configSig = (c: { name?: string; projects?: unknown[]; people?: Record<string, unknown>[] }) =>
  JSON.stringify([c.name, (c as { teamRooms?: unknown }).teamRooms, c.projects, (c.people ?? []).map((p) => [p.key, p.name, p.role, p.model, p.variant, p.shirt, p.row, p.teamLead])]);
let loadedSig = '';
export const changedConfig = (c: Parameters<typeof configSig>[0]) => configSig(c) !== loadedSig;

export async function loadConfig(): Promise<OfficeConfig> {
  const r = await fetch('/config');
  const c = await r.json();
  loadedSig = configSig(c);
  const people: OfficePerson[] = (c.people ?? []).map((p: Record<string, string>) => ({
    key: p.key, agent: p.agent, project: p.project, name: p.name ?? p.agent, role: p.role ?? '',
    color: p.shirt ?? '#3b82f6', model: p.model, variant: p.variant, roomName: p.roomName ?? p.project,
    row: Number(p.row) > 0 ? Number(p.row) : undefined,
    teamLead: (p as Record<string, unknown>).teamLead === true,
  }));
  // One Boss for the whole office: every project's main session is shown on the same person.
  const leads = people.filter((p) => p.agent === 'main');
  const lead: OfficePerson = { ...(leads[0] ?? { name: 'Boss', role: 'Boss', color: '#2b2f3a', project: '', roomName: '' }), key: LEAD, agent: 'main' } as OfficePerson;
  const cfg = { design: c.design, name: c.name ?? 'Office', rooms: c.teamRooms ?? (c.projects ?? []).map((p: OfficeProject) => p.room), people: [lead, ...people.filter((p) => p.agent !== 'main')], projects: c.projects ?? [] };
  globalThis.__MY_OFFICE__ = cfg;
  document.title = cfg.name;
  return cfg;
}

export const office = (): OfficeConfig => globalThis.__MY_OFFICE__ ?? { name: 'Office', rooms: [], people: [], projects: [] };
export const LEAD = 'rehber';
export const isLead = (p: OfficePerson) => p.agent === 'main';
/** The team rooms, in the building's order: office.json "rooms", then any project whose room is not listed there.
 *  Every project has a room in 3D: the building grows to the east when there are more than three (myoffice/wing.ts). */
export const teamRoomNames = (): string[] => {
  const out: string[] = [], seen = new Set<string>();
  for (const r of [...office().rooms, ...office().projects.map((p) => p.room)]) {
    const k = String(r ?? '').toLowerCase();
    if (k && !seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out;
};
const shownRooms = () => new Set(teamRoomNames().map((r) => r.toLowerCase()));
export const inBuilding = (p: OfficePerson) => isLead(p) || shownRooms().has(String(p.roomName ?? '').toLowerCase());
/** A project whose room is not in the building: its events are not shown in 3D. */
export const offBuilding = (projectId: string) => {
  const p = office().projects.find((x) => x.id === projectId);
  return !!p && !shownRooms().has(String(p.room ?? '').toLowerCase());
};
/** The person a hook event belongs to: a project's sub-agent, or the office's one Boss. */
export const keyFor = (project: string, agent?: string | null) => (!agent || agent === 'main' ? LEAD : `${project}:${agent}`);
export const personOf = (key: string) => office().people.find((p) => p.key === key);
export const gender = (p: OfficePerson): 'f' | 'm' => (/female/i.test(p.model ?? '') ? 'f' : 'm');

/** The original office's desk/screen style a person gets: the Boss is the manager; others by their agent name. */
export type DeskStyle = 'manager' | 'developer' | 'designer' | 'qa' | 'research' | 'marketing';
export function styleOf(key: string): DeskStyle {
  if (key === LEAD) return 'manager';
  const a = key.replace(/^.*:/, '');
  if (/market|video|social|content|ads/i.test(a)) return 'marketing';
  if (/front|web|site|ui|design|ux|mobile|ios|android/i.test(a)) return 'designer';
  if (/qa|test|quality|review/i.test(a)) return 'qa';
  if (/research|doc|data|ml|ai|analy|writer/i.test(a)) return 'research';
  return 'developer';
}
