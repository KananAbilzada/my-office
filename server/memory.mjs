// Each project's memory: facts its workers keep for later, in projects/<id>/memory/ (MEMORY.md is the index, one file per
// fact). By default Claude keeps them in ~/.claude/projects/<folder>/memory: only on this computer, and workers on other
// AIs never see them. Claude gets this folder as its own memory folder (autoMemoryDirectory), the others get the same
// folder and its index in their instructions. Only this project's workers get it; rules have their own place (rules.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectDir } from './lib.mjs';

export const memoryDir = (projectId) => path.join(projectDir(projectId), 'memory');
const INDEX_LIMIT = 12000; // characters of MEMORY.md that go into the instructions of a worker on another AI

/** Makes the project's memory folder if it is missing, and returns it. The first time, the notes Claude already keeps for
 *  the project's folder are copied in (the originals stay). null if it cannot be made: Claude then uses its own folder. */
export function ensureMemory(project) {
  const dir = memoryDir(project.id);
  try {
    if (fs.existsSync(dir)) return dir;
    const tmp = `${dir}.new-${process.pid}`;
    fs.mkdirSync(path.join(tmp, 'private'), { recursive: true });
    fs.writeFileSync(path.join(tmp, '.gitignore'), '# logins of test accounts: never in git\nprivate/\n');
    const old = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', project.path.replace(/[^a-zA-Z0-9]/g, '-'), 'memory');
    const notes = fs.existsSync(old) ? fs.readdirSync(old, { withFileTypes: true }).filter((f) => f.isFile() && f.name.endsWith('.md')) : [];
    for (const f of notes) fs.copyFileSync(path.join(old, f.name), path.join(tmp, f.name));
    fs.renameSync(tmp, dir);
    console.log(`🧠 ${project.id}: memory folder made (${dir})${notes.length ? `, ${notes.length} notes copied from Claude's own` : ''}`);
    return dir;
  } catch (e) {
    console.error(`⚠️ ${project.id}: no memory folder: ${e.message}`);
    return fs.existsSync(dir) ? dir : null;
  }
}

/** How the memory is used: part of every worker's instructions. */
export const memoryRules = (project) => `# This project's memory (office rule)
Facts worth keeping for later (how something works, a state, a date, where something is, "remember that...") go into this project's memory folder, \`${memoryDir(project.id)}\`. Every worker on this project uses it, whatever AI they run on; other projects do not see it. If you know another memory folder for this project, this one replaces it.
- \`MEMORY.md\` there is the index. When the answer may be in a note, look in the index and open the note before you ask the user.
- To save: one fact per file (\`short-name.md\`) and one line for it in \`MEMORY.md\`: \`- [Title](short-name.md) — what it is about\`. If there is already a note on the subject, change that note; delete one that turned out wrong. Use Read, Edit and Write, not shell commands.
- Logins, passwords, PINs and keys only in a note inside its \`private/\` folder, which stays out of git. The \`MEMORY.md\` line says which account it is and never shows the login itself.
- Rules from the user ("don't...", "always...") are not memory: they go where the section above says.`;

/** The index itself, for those who do not get it from Claude. '' if there are no notes yet. */
export function memoryIndex(project) {
  let text = '';
  try { text = fs.readFileSync(path.join(memoryDir(project.id), 'MEMORY.md'), 'utf8').trim(); } catch {}
  if (!text) return '';
  return `# The memory index now (MEMORY.md)\n${text.length > INDEX_LIMIT ? `${text.slice(0, INDEX_LIMIT)}\n(cut here: read the file for the rest)` : text}`;
}

/** Is this file (a real path) a note in the project's memory? */
export function isMemoryNote(projectId, target) {
  try {
    const rel = path.relative(fs.realpathSync(memoryDir(projectId)), target);
    return !!rel && !path.isAbsolute(rel) && rel.split(path.sep)[0] !== '..' && rel.endsWith('.md');
  } catch { return false; }
}
