// Project portal: a local page a worker builds (e.g. a product catalog) and the feedback the user writes on it.
//   projects/<id>/project.json → "portal": { "dir": "research/catalog", "agent": "research" }
//   GET  /portal/<id>/…        → <project>/<dir>/… (page files and images only)
//   POST /api/portal/apply     → feedback is written to <dir>/feedback.json, the "agent" is told
// Products with no feedback are left alone. The page is on the same address as the office, so the CSP lets its code reach only its own files.
import fs from 'node:fs';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
};
const CSP = "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// id → what the worker is told (same as the buttons on the page)
const VERDICTS = {
  like: 'liked (Like), look for similar ones too', dislike: 'disliked (Dislike), do not show it again and do not spend time on it',
  pick: 'WE SELL IT, get it ready for sale', '': 'no feedback button chosen',
};
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;

const dirOf = (p) => {
  const dir = typeof p?.portal?.dir === 'string' ? path.resolve(p.path, p.portal.dir) : null;
  return dir && dir.startsWith(path.resolve(p.path) + path.sep) ? dir : null;
};

/** /portal/<id>/<file>. getProject: id → project. */
export function servePortal(res, pathname, getProject) {
  const end = (code, text = '') => void res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
  const m = pathname.match(/^\/portal\/([\w-]+)(\/.*)?$/);
  const dir = m && dirOf(getProject(m[1]));
  if (!dir) return end(404, 'Portal not found');
  if (!m[2]) return void res.writeHead(302, { location: `/portal/${m[1]}/` }).end();
  let rel;
  try { rel = decodeURIComponent(m[2].slice(1)) || 'index.html'; } catch { return end(400); }
  const type = TYPES[path.extname(rel).toLowerCase()];
  if (!type || rel.split('/').some((s) => s.startsWith('.'))) return end(404, 'Not found');
  // realpath: a symbolic link inside the folder cannot lead outside it either
  let file;
  try {
    file = fs.realpathSync(path.join(dir, rel));
    if (!file.startsWith(fs.realpathSync(dir) + path.sep) || !fs.statSync(file).isFile()) return end(404, 'Not found');
  } catch { return end(404, 'Not found'); }
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP });
  fs.createReadStream(file).pipe(res);
}

// The cards on the built page (data-slug="…" in index.html): besides products/<slug>.json, a page may show cards
// made from other data (e.g. c-<name> candidates, q-<id> question cards); feedback on those is accepted too.
let pageCache = { file: '', mtime: 0, slugs: new Set() };
function pageSlugs(dir) {
  const file = path.join(dir, 'index.html');
  const mtime = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (pageCache.file !== file || pageCache.mtime !== mtime) {
    let html = '';
    try { html = fs.readFileSync(file, 'utf8'); } catch { /* no page yet */ }
    pageCache = { file, mtime, slugs: new Set([...html.matchAll(/data-slug="([a-z0-9][a-z0-9-]{0,80})"/g)].map((m) => m[1])) };
  }
  return pageCache.slugs;
}
const isCard = (dir, slug) => SLUG.test(slug ?? '') && (fs.existsSync(path.join(dir, 'products', `${slug}.json`)) || pageSlugs(dir).has(slug));

/** Writes the feedback and returns the text to send to the worker: { feedback, text }. */
export function applyFeedback(project, changes) {
  const dir = dirOf(project);
  if (!dir) throw new Error('This project has no portal');
  if (!Array.isArray(changes) || !changes.length || changes.length > 200) throw new Error('Nothing to apply');
  const file = path.join(dir, 'feedback.json');
  let feedback = {};
  try { feedback = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error('feedback.json could not be read, nothing was saved'); }
  const at = new Date().toISOString();
  const lines = changes.map(({ slug, verdict = '', note = '' }) => {
    if (!isCard(dir, slug)) throw new Error(`Card not found: ${String(slug).slice(0, 90)}, reload the page`);
    if (!Object.hasOwn(VERDICTS, verdict) || typeof note !== 'string' || note.length > 1000) throw new Error('Invalid feedback');
    const n = note.trim();
    if (verdict || n) feedback[slug] = { verdict, note: n, at }; else delete feedback[slug];
    return `- ${slug}: ${verdict || n ? VERDICTS[verdict] : 'feedback withdrawn, waiting for approval again'}${n ? `. Note: ${n}` : ''}`;
  });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(feedback, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  const where = path.relative(project.path, file);
  return { feedback, text: `I applied my feedback in the portal (all of it: ${where}):\n${lines.join('\n')}\n\nTake these into account. I gave no feedback on products not in the list, leave them as they are.` };
}
