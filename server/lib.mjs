// Shared settings for the server, the hook and the scripts.
//
// Everything is kept in the My Office folder:
//   projects/<name>/project.json  the project's room: room name, color, workers
//   projects/<name>/agents/*.md   Claude Code agents
//   .runtime/links.json           where each project lives on this computer (rebuilt after a move)
// The building (all rooms) is built automatically from the projects in server/building.mjs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOST = '127.0.0.1';
// port: MY_OFFICE_PORT, else office.json → "port", else 4800 (two offices can run on one computer on separate ports)
const officePort = () => { try { return Number(JSON.parse(fs.readFileSync(path.join(ROOT, 'office.json'), 'utf8')).port) || 0; } catch { return 0; } };
export const PORT = Number(process.env.MY_OFFICE_PORT || officePort() || 4800);
/** model that can be written in an agent file and in office.json: "claude-opus-5-5", "opus" or "provider/model" */
export const MODEL_RE = /^[\w.\-[\]]{1,60}$|^[\w.-]{1,40}\/[\w.\-:/@]{1,100}$/;
export const RUNTIME = path.join(ROOT, '.runtime');
// What you attach to a message, one folder per project. As in Claude Code, nothing is written into the project itself;
// the workers of that project may read this folder without asking (additionalDirectories in tasks.mjs)
export const UPLOADS = path.join(RUNTIME, 'uploads');
export const uploadsDir = (projectId) => {
  const dir = path.join(UPLOADS, path.basename(String(projectId)));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
};
export const PROJECTS = path.join(ROOT, 'projects');
const TOKEN_FILE = path.join(RUNTIME, 'token');
const LINKS_FILE = path.join(RUNTIME, 'links.json');

// Secret key that lets the hook send events to the server.
// Other sites in the browser do not know this key, so they cannot send fake events.
export function ensureToken() {
  try {
    return fs.readFileSync(TOKEN_FILE, 'utf8').trim();
  } catch {
    fs.mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
    const token = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(TOKEN_FILE, token, { mode: 0o600 });
    return token;
  }
}

export function readToken() {
  try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return null; }
}

// ---------- project links ----------
export function readLinks() {
  try { return JSON.parse(fs.readFileSync(LINKS_FILE, 'utf8')); } catch { return {}; }
}
export function writeLinks(links) {
  fs.mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
  fs.writeFileSync(LINKS_FILE, JSON.stringify(links, null, 2) + '\n');
}

export const projectDir = (name) => path.join(PROJECTS, name);
export const projectFile = (name) => path.join(PROJECTS, name, 'project.json');
export const agentsDir = (name) => path.join(PROJECTS, name, 'agents');

// The project's real folder: the link if there is one, else projects/<name> itself
export const projectPath = (name) => readLinks()[name] ?? projectDir(name);

export function listProjects() {
  try {
    return fs.readdirSync(PROJECTS).filter((n) => fs.existsSync(projectFile(n))).sort();
  } catch { return []; }
}

export const trim = (s, n) => (typeof s === 'string' ? (s.length > n ? s.slice(0, n - 1) + '…' : s) : undefined);

// ---------- your files vs. the engine ----------
// Everything you own lives in folders git never touches: office.json, office/, projects/, workspace/, designs/<yours>,
// .runtime/. The repo only ships starting copies in defaults/. The first run copies them over; after that they are
// yours, so `git pull` (npm run update) never overwrites or conflicts with your agents, rooms, rules or limits.
export const DEFAULTS = path.join(ROOT, 'defaults');
export const WORKSPACE = path.join(ROOT, 'workspace');
export function ensureUserFiles() {
  const made = [];
  const copy = (from, to) => { fs.cpSync(from, to, { recursive: true, errorOnExist: false, force: false }); made.push(path.relative(ROOT, to)); };
  // the Boss's rules
  const rules = path.join(ROOT, 'office', 'rehber.md');
  if (!fs.existsSync(rules)) copy(path.join(DEFAULTS, 'office', 'rehber.md'), rules);
  // no projects yet: start with the Demo Studio example and its sample app
  const hasProject = fs.existsSync(PROJECTS) && fs.readdirSync(PROJECTS).some((d) => fs.existsSync(path.join(PROJECTS, d, 'project.json')));
  if (!hasProject) copy(path.join(DEFAULTS, 'projects', 'demo'), path.join(PROJECTS, 'demo'));
  const demoApp = path.join(WORKSPACE, 'demo-app');
  if (fs.existsSync(path.join(PROJECTS, 'demo')) && !fs.existsSync(demoApp)) copy(path.join(DEFAULTS, 'demo-app'), demoApp);
  return made;
}
