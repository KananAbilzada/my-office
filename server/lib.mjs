// Server, hook və skriptlər üçün ortaq parametrlər.
//
// Hər şey My Office qovluğunda saxlanılır:
//   projects/<ad>/project.json  layihənin otağı: otaq adı, rəngi, işçiləri
//   projects/<ad>/agents/*.md   Claude Code agentləri
//   .runtime/links.json         bu kompüterdə hansı layihənin harada olduğu (köçürüləndə yenidən yaradılır)
// Bina (bütün otaqlar) server/building.mjs-də layihələrdən avtomatik qurulur.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const HOST = '127.0.0.1';
// port: MY_OFFICE_PORT, yoxsa office.json → "port", yoxsa 4800 (bir kompüterdə iki ofis ayrı portlarda işləyə bilir)
const officePort = () => { try { return Number(JSON.parse(fs.readFileSync(path.join(ROOT, 'office.json'), 'utf8')).port) || 0; } catch { return 0; } };
export const PORT = Number(process.env.MY_OFFICE_PORT || officePort() || 4800);
/** agent faylında və office.json-da yazıla bilən model: "claude-opus-5-5", "opus" və ya "provayder/model" */
export const MODEL_RE = /^[\w.\-[\]]{1,60}$|^[\w.-]{1,40}\/[\w.\-:/@]{1,100}$/;
export const RUNTIME = path.join(ROOT, '.runtime');
export const PROJECTS = path.join(ROOT, 'projects');
const TOKEN_FILE = path.join(RUNTIME, 'token');
const LINKS_FILE = path.join(RUNTIME, 'links.json');

// Hook-un serverə hadisə göndərə bilməsi üçün gizli açar.
// Brauzerdəki başqa saytlar bu açarı bilmir, ona görə saxta hadisə göndərə bilmirlər.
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

// ---------- layihə bağlantıları ----------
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

// Layihənin real qovluğu: bağlantı varsa ora, yoxsa projects/<ad> özü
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
