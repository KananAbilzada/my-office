// Layihəni ofisə qoşur. Agentlər və ofis planı My Office/projects/<ad>/ qovluğunda saxlanılır.
//
//   npm run connect -- <ad> /yol/layihe --room "Studio"   qoşur (yeni kompüterdə də eyni əmr)
//   npm run connect -- <ad> --room "Yeni ad"                 otağın adını dəyişir
//   npm run connect -- <ad> --off                            ayırır (My Office-dakı fayllar qalır)
//
// Layihə qovluğunda yalnız iki şey yaranır, ikisi də --off ilə silinir:
//   .claude/agents               → My Office/projects/<ad>/agents qovluğuna qısayol
//   .claude/settings.local.json  → hook qeydləri (bu fayl şəxsidir, git-ə düşmür)
// My Office silinsə belə, hook-lar səssizcə heç nə etmir və Claude-a mane olmur.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, agentsDir, projectFile, projectDir, readLinks, writeLinks, PORT } from '../server/lib.mjs';

const args = process.argv.slice(2);
const off = args.includes('--off');
const importAgents = args.includes('--import');
const roomIdx = args.indexOf('--room');
const room = roomIdx >= 0 ? args[roomIdx + 1] : undefined;
if (roomIdx >= 0) args.splice(roomIdx, 2);
const [name, target] = args.filter((a) => !a.startsWith('--'));

const fail = (msg) => { console.error(`✖ ${msg}`); process.exit(1); };
if (!name || !/^[a-z0-9][a-z0-9_-]*$/i.test(name)) {
  fail('İstifadə: npm run connect -- <ad> /yol/layihe   (ad: hərf, rəqəm, - və _)');
}
if (name === 'office') fail('"office" adı ofis Rəhbərinin söhbəti üçün saxlanılıb, başqa ad seçin.');

const links = readLinks();
const PROJECT = path.resolve(target ?? links[name] ?? '');
if (!target && !links[name]) fail(`"${name}" üçün layihə qovluğu göstərilməyib.`);
if (!fs.existsSync(PROJECT) || !fs.statSync(PROJECT).isDirectory()) fail(`Qovluq tapılmadı: ${PROJECT}`);

const CLAUDE_DIR = path.join(PROJECT, '.claude');
const SETTINGS = path.join(CLAUDE_DIR, 'settings.local.json');
const LINK = path.join(CLAUDE_DIR, 'agents');
const OUR_AGENTS = agentsDir(name);
const HOOK = path.join(ROOT, 'server', 'hook.mjs');
// "|| true": My Office silinsə və ya köçsə, hook xəta vermədən heç nə etmir
const COMMAND = `node "${HOOK}" 2>/dev/null || true`;
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'SubagentStart', 'SubagentStop', 'Stop'];
const isOurs = (h) => typeof h?.command === 'string' && h.command.includes('server/hook.mjs') && h.command.includes(ROOT);

// ---------- hook-lar ----------
// file: .claude/settings.local.json; bizim hook-ları silir və (enable olsa) yenidən əlavə edir
function hookSettings(file, enable) {
  let s;
  try {
    s = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  } catch (e) {
    fail(`${file} oxunmadı (JSON səhvi): ${e.message}`);
  }
  s.hooks ??= {};
  for (const ev of Object.keys(s.hooks)) {
    s.hooks[ev] = s.hooks[ev]
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !isOurs(h)) }))
      .filter((g) => g.hooks.length);
    if (!s.hooks[ev].length) delete s.hooks[ev];
  }
  if (enable) for (const ev of EVENTS) (s.hooks[ev] ??= []).push({ hooks: [{ type: 'command', command: COMMAND, timeout: 3 }] });
  if (!Object.keys(s.hooks).length) delete s.hooks;
  return s;
}
const settings = hookSettings(SETTINGS, !off);

// İşçinin öz qovluğu ("dir", məs. "Frontend"): Claude həmin qovluqda açılanda
// ana qovluğun .claude ayarını oxumur, ona görə hook-lar ora da yazılır.
const PJ = projectFile(name);
const readProject = () => (fs.existsSync(PJ) ? JSON.parse(fs.readFileSync(PJ, 'utf8')) : null);
function workerDirs(proj) {
  const out = [];
  for (const p of proj?.people ?? []) {
    if (typeof p.dir !== 'string' || !p.dir) continue;
    const d = path.resolve(PROJECT, p.dir);
    const rel = path.relative(PROJECT, d);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { console.log(`  ⚠ ${p.agent}: "dir" layihə qovluğunun içində olmalıdır, ötürüldü`); continue; }
    if (!fs.existsSync(d)) { console.log(`  ⚠ ${p.agent}: qovluq tapılmadı (${d}), ötürüldü`); continue; }
    out.push(d);
  }
  return out;
}
function syncWorkerHooks(proj, enable) {
  for (const d of workerDirs(proj)) {
    const file = path.join(d, '.claude', 'settings.local.json');
    if (!enable && !fs.existsSync(file)) continue;
    const s = hookSettings(file, enable);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(s, null, 2) + '\n');
    console.log(`  ✓ hook-lar ${enable ? 'yazıldı' : 'silindi'}: ${file}`);
  }
}

// ---------- ayırmaq ----------
if (off) {
  if (fs.existsSync(SETTINGS)) fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
  syncWorkerHooks(readProject(), false);
  const st = fs.lstatSync(LINK, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() && path.resolve(CLAUDE_DIR, fs.readlinkSync(LINK)) === OUR_AGENTS) fs.unlinkSync(LINK);
  delete links[name];
  writeLinks(links);
  console.log(`✓ "${name}" ayrıldı: hook-lar və agent qısayolu silindi.`);
  console.log(`  Agentlər və ofis planı qalır: ${projectDir(name)}`);
  process.exit(0);
}

// ---------- qoşmaq ----------
fs.mkdirSync(OUR_AGENTS, { recursive: true });
fs.mkdirSync(CLAUDE_DIR, { recursive: true });

// layihədə artıq agentlər varsa: --import ilə My Office-a köçürülür, yoxsa dayanırıq
const existing = fs.lstatSync(LINK, { throwIfNoEntry: false });
const pointsToUs = existing?.isSymbolicLink() && path.resolve(CLAUDE_DIR, fs.readlinkSync(LINK)) === OUR_AGENTS;
if (existing && !pointsToUs) {
  let src = null;
  try { src = fs.realpathSync(LINK); } catch {} // qırıq qısayol
  const files = src ? fs.readdirSync(src).filter((f) => f.endsWith('.md')) : [];
  if (files.length && !importAgents) {
    fail(`${LINK} qovluğunda artıq ${files.length} agent var. Onları My Office-a köçürmək üçün sonuna --import əlavə edin.`);
  }
  for (const f of files) {
    const dest = path.join(OUR_AGENTS, f);
    if (fs.existsSync(dest)) console.log(`  ⚠ ${f} My Office-da artıq var, köhnəsi saxlanmadı (layihədəki versiya: ${path.join(src, f)})`);
    else fs.copyFileSync(path.join(src, f), dest);
  }
  if (existing.isSymbolicLink()) fs.unlinkSync(LINK);
  else fs.renameSync(LINK, `${LINK}.backup-${Date.now()}`); // real qovluğu silmirik, ehtiyat nüsxə kimi saxlayırıq
  if (files.length) console.log(`✓ ${files.length} agent My Office-a köçürüldü`);
}
if (!pointsToUs) fs.symlinkSync(OUR_AGENTS, LINK, 'dir');

fs.writeFileSync(SETTINGS, JSON.stringify(settings, null, 2) + '\n');
links[name] = PROJECT;
writeLinks(links);

// layihənin otağı (project.json): otaq adı və işçilər
const agents = readAgents(OUR_AGENTS);
let project = readProject();
if (!project) {
  // köhnə formatdan (layihədəki .claude/office.json) işçiləri götürürük
  const legacy = path.join(CLAUDE_DIR, 'office.json');
  const old = fs.existsSync(legacy) ? JSON.parse(fs.readFileSync(legacy, 'utf8')) : null;
  project = { room: room ?? old?.name ?? name, people: old?.people ?? defaultPeople(agents) };
  if (old) { fs.unlinkSync(legacy); console.log('✓ Layihədəki köhnə office.json-dan işçilər götürüldü'); }
}
if (room) project.room = room;
// yeni əlavə olunan agentlərə avtomatik işçi veririk
const have = new Set(project.people.map((p) => p.agent));
for (const p of defaultPeople(agents)) if (!have.has(p.agent)) project.people.push(p);
fs.writeFileSync(PJ, JSON.stringify(project, null, 2) + '\n');
syncWorkerHooks(project, true);

console.log(`✓ "${name}" qoşuldu → ${PROJECT}
  Otaq:      ${project.room}
  Agentlər:  ${agents.join(', ') || '(hələ yoxdur)'}
  Fayllar:   ${projectDir(name)}

Növbəti addımlar:
  1. Ofisi açın (açıqdırsa, otaq özü əlavə olunur):   npm start
  2. Claude Code-u həmin layihədə YENİDƏN açın (hook-lar və agentlər sessiya başlayanda oxunur).
  3. Brauzer: http://127.0.0.1:${PORT}
`);

// ---------- köməkçilər ----------
function readAgents(dir) {
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort(); } catch { return []; }
  return files.map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const m = text.match(/^---\s*\n([\s\S]*?)\n---/);
    const n = m?.[1].match(/^name:\s*["']?([^"'\n]+?)["']?\s*$/m)?.[1];
    return n || f.replace(/\.md$/, '');
  });
}

// agentlər üçün standart işçilər (adları və görünüşü project.json-da dəyişə bilərsiniz)
function defaultPeople(agents) {
  const NAMES = ['Aysel', 'Murad', 'Nigar', 'Tural', 'Leyla', 'Rauf', 'Günay', 'Orxan', 'Səbinə', 'Kamran'];
  const SHIRTS = ['#3b82c4', '#b05cc2', '#e8684a', '#2f9e64', '#d4a017', '#0ea5e9', '#ec4899', '#7c4dff'];
  const SKINS = ['#f6cfae', '#d6a07a', '#ecbd96', '#a56d4a', '#c8956b'];
  const HAIRS = ['#1d1a1a', '#3a2a20', '#6b4a32', '#8e4a2c', '#d8b46a'];
  return [
    { agent: 'main', name: 'Rəhbər', role: 'Əsas agent (Claude)', shirt: '#2b2f3a', skin: '#ecbd96', hair: '#3a2a20', pants: '#22252c' },
    ...agents.map((a, i) => ({
      agent: a, name: NAMES[i % NAMES.length], role: a,
      shirt: SHIRTS[i % SHIRTS.length], skin: SKINS[i % SKINS.length], hair: HAIRS[i % HAIRS.length],
    })),
  ];
}
