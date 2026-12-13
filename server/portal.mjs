// Layihə portalı: işçinin hazırladığı lokal səhifə (məs. məhsul kataloqu) və istifadəçinin ona yazdığı rəylər.
//   projects/<id>/project.json → "portal": { "dir": "research/catalog", "agent": "research" }
//   GET  /portal/<id>/…        → <layihə>/<dir>/… (yalnız səhifə faylları və şəkillər)
//   POST /api/portal/apply     → rəylər <dir>/feedback.json-a yazılır, "agent" xəbər tutur
// Rəylərdə olmayan məhsula toxunulmur. Səhifə ofislə eyni ünvandadır, ona görə CSP içindəki kodu yalnız öz fayllarına icazə verir.
import fs from 'node:fs';
import path from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif',
};
const CSP = "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// id → işçiyə deyilən söz (səhifədəki düymələrlə eyni)
const VERDICTS = {
  pick: 'SEÇİRƏM, satışa hazırlayın', great: 'çox yaxşıdır', interesting: 'maraqlıdır',
  ignore: 'ignore et (yalnız bu məhsul kənara)', never: 'ümumiyyətlə göstərmə (bunu və oxşarlarını bir də gətirmə)', '': 'rəy düyməsi seçilməyib',
};
const SLUG = /^[a-z0-9][a-z0-9-]{0,80}$/;

const dirOf = (p) => {
  const dir = typeof p?.portal?.dir === 'string' ? path.resolve(p.path, p.portal.dir) : null;
  return dir && dir.startsWith(path.resolve(p.path) + path.sep) ? dir : null;
};

/** /portal/<id>/<fayl>. getProject: id → layihə. */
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
  // realpath: qovluqdakı simvolik link də qovluqdan kənara çıxara bilməz
  let file;
  try {
    file = fs.realpathSync(path.join(dir, rel));
    if (!file.startsWith(fs.realpathSync(dir) + path.sep) || !fs.statSync(file).isFile()) return end(404, 'Not found');
  } catch { return end(404, 'Not found'); }
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': CSP });
  fs.createReadStream(file).pipe(res);
}

/** Rəyləri yazır və işçiyə göndəriləcək mətni qaytarır: { feedback, text }. */
export function applyFeedback(project, changes) {
  const dir = dirOf(project);
  if (!dir) throw new Error('This project has no portal');
  if (!Array.isArray(changes) || !changes.length || changes.length > 200) throw new Error('Nothing to apply');
  const file = path.join(dir, 'feedback.json');
  let feedback = {};
  try { feedback = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw new Error('feedback.json could not be read, nothing was saved'); }
  const at = new Date().toISOString();
  const lines = changes.map(({ slug, verdict = '', note = '' }) => {
    if (!SLUG.test(slug ?? '') || !fs.existsSync(path.join(dir, 'products', `${slug}.json`))) throw new Error('Product not found, reload the page');
    if (!Object.hasOwn(VERDICTS, verdict) || typeof note !== 'string' || note.length > 1000) throw new Error('Invalid feedback');
    const n = note.trim();
    if (verdict || n) feedback[slug] = { verdict, note: n, at }; else delete feedback[slug];
    return `- ${slug}: ${verdict || n ? VERDICTS[verdict] : 'rəy geri götürüldü, yenə təsdiq gözləyir'}${n ? `. Qeyd: ${n}` : ''}`;
  });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(feedback, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  const where = path.relative(project.path, file);
  return { feedback, text: `Portalda rəylərimi tətbiq etdim (hamısı: ${where}):\n${lines.join('\n')}\n\nBunları nəzərə al. Siyahıda olmayan məhsullara rəy verməmişəm, onlar olduğu kimi qalsın.` };
}
