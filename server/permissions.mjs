// The user's permission list is one list for every AI: what they allow one AI, the others don't ask again.
// Claude reads .claude/settings*.json itself. Gemini and ChatGPT don't, so the office applies the same list to their requests.
//   'deny'  → the list forbids it
//   'allow' → the list allows it and none of the checks below stop it
//   null    → the office asks the user, as before
// Always asked, even when the list allows the tool: deleting, writing outside the project, touching the permission files.
// A shell command is checked by its text: what a script does inside itself can't be seen here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const FILES = (dir) => [
  path.join(os.homedir(), '.claude', 'settings.json'),
  path.join(dir, '.claude', 'settings.json'),
  path.join(dir, '.claude', 'settings.local.json'),
];

/** Read fresh every time: a change in the list works right away. A broken file gives null: then everything is asked. */
export function readRules(dir, files = FILES(dir)) {
  const rules = { allow: [], deny: [], ask: [] };
  for (const f of files) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch (e) { if (e.code === 'ENOENT') continue; return null; }
    try {
      const p = JSON.parse(text).permissions ?? {};
      for (const k of Object.keys(rules)) if (Array.isArray(p[k])) rules[k].push(...p[k].filter((r) => typeof r === 'string'));
    } catch { return null; }
  }
  return rules;
}

const parse = (rule) => { const m = /^([^()]+)(?:\(([\s\S]*)\))?$/.exec(rule.trim()); return m ? { tool: m[1], spec: m[2] === '*' ? undefined : m[2] } : null; };
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const sameTool = (rule, tool) => rule === tool
  || (EDITS.has(tool) && (rule === 'Edit' || rule === 'Write'))
  || (rule.startsWith('mcp__') && tool.startsWith(`${rule.replace(/__\*$/, '')}__`));

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bashPattern = (spec) => {
  const s = spec.trim().replace(/:\*$/, ' *');
  const open = s.endsWith(' *');
  return new RegExp(`^${(open ? s.slice(0, -2) : s).split('*').map(escape).join('.*')}${open ? '(\\s[\\s\\S]*)?' : ''}$`);
};
const firstWord = (spec) => spec.trim().split(/[\s:*]/)[0];
const segments = (cmd) => cmd.split(/&&|\|\||[;|&\n()`{}]/).map((s) => s.trim()
  .replace(/^(?:(?:[A-Za-z_]\w*=\S*|env|command|exec|nohup|time|then|do|else)\s+)+/, '')).filter(Boolean);

const real = (p) => {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest); } catch {
      const up = path.dirname(cur);
      if (up === cur) return path.resolve(p);
      rest.unshift(path.basename(cur));
      cur = up;
    }
  }
};
const inside = (dir, target) => { const rel = path.relative(dir, target); return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)); };
const guarded = (dir, target) => /^\.(claude|git)(\/|$)/.test(path.relative(dir, target));

function fileOk(dir, file) {
  if (typeof file !== 'string' || !file.trim()) return false;
  const root = real(dir);
  const plain = path.resolve(dir, file);
  const target = real(plain);
  return inside(root, target) && !guarded(root, target) && !guarded(path.resolve(dir), plain);
}

const DELETES = /(?:^|[^\w.-])(?:rm|rmdir|unlink|shred|srm|trash|dd|mkfs\w*|diskutil)(?=\s|$)|\s-delete\b|\bgit\s+(?:clean|reset|checkout|restore|push)\b|\b(?:rmtree|removedirs|rmdirSync|rmSync|unlinkSync)\b|\bos\.(?:remove|unlink|rmdir)\b|\.(?:unlink|rmdir)\(|\bfs\.(?:promises\.)?(?:rm|unlink)\b/;
const PRIVATE = /\.claude\/|\.ssh\b|\.gnupg\b|\.aws\b|Keychains|\bsecurity\s+(?:find|dump|export|delete|add)|\b(?:crontab|launchctl|osascript)\b/;

/** Signing in with a key (ssh -i ~/.ssh/key host) is using ssh, not reading the key. Only that argument is left out of the check. */
const withoutKeyArg = (cmd) => cmd.replace(/(^|[;&|\n]\s*)((?:ssh|scp|sftp)\s[^;&|\n]*)/g, (all, start, call) => start
  + call.replace(/(\s)(?:-i\s*|-o\s*IdentityFile[=\s])(?:"[^"$`]*"|'[^']*'|[^\s"'$`;|&<>()]+)(?=\s)/g, '$1'));

/** Where the command writes with >, >>, tee, cp, mv, ln, install: inside the project or in the temp folder. */
function writesOk(dir, cmd) {
  const temps = ['/tmp', os.tmpdir()].map(real);
  const ok = (raw) => {
    const t = raw.replace(/^["']|["']$/g, '');
    if (/^&?\d$|^\/dev\/(?:null|stdout|stderr)$/.test(t)) return true;
    if (!t || /[$`*?~]/.test(t)) return false; // can't tell where it goes
    const target = path.resolve(dir, t);
    return fileOk(dir, target) || temps.some((d) => inside(d, real(target)));
  };
  const word = `"[^"]*"|'[^']*'|[^\\s;|&<>()]+`;
  // quoted text (inline code, search words) may hold ">" that is not a redirect; the quoted target itself is kept
  const bare = cmd.replace(/<<-?\s*(["']?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g, '$3')
    .replace(/\\[\s\S]/g, (x) => (/["']/.test(x) ? '_' : x))
    .replace(/(>{1,2}\|?\s*)?("(?:[^"\\]|\\.)*"|'[^']*')/g, (all, redirect) => (redirect ? all : 'Q'));
  for (const m of bare.matchAll(new RegExp(`>{1,2}\\|?\\s*(&\\d|${word})`, 'g'))) if (!ok(m[1])) return false;
  const changesFolder = /(?:^|[;&|\n(]\s*)(?:cd|pushd)\s/.test(bare);
  for (const s of segments(cmd)) {
    const m = /^(tee|cp|mv|ln|install|rsync|scp)\s+([\s\S]*)$/.exec(s);
    if (!m) continue;
    const args = (m[2].match(new RegExp(word, 'g')) ?? []).filter((a) => !a.startsWith('-'));
    if (changesFolder || !args.length) return false;
    if (!(m[1] === 'tee' || m[1] === 'mv' ? args : args.slice(-1)).every(ok)) return false;
  }
  if (changesFolder && />/.test(bare.replace(/\d?>{1,2}\s*(?:&\d|\/dev\/null)/g, ''))) return false;
  return true;
}

export function decide({ dir, tool, input = {}, mode, mustAsk = false, rules = readRules(dir) }) {
  if (!rules || tool === 'AskUserQuestion') return null;
  const find = (list) => list.map(parse).filter((r) => r && sameTool(r.tool, tool));
  const cmd = tool === 'Bash' ? String(input.command ?? '') : '';

  const deny = find(rules.deny);
  if (deny.some((r) => r.spec === undefined)) return 'deny';
  if (tool === 'Bash') {
    const parts = [cmd.trim(), ...segments(cmd)];
    if (deny.some((r) => parts.some((s) => bashPattern(r.spec).test(s)))) return 'deny';
    // the forbidden word is somewhere else in the command (bash -c "sudo ..."): the user looks at it
    if (deny.some((r) => firstWord(r.spec) && new RegExp(`(?:^|[^\\w-])${escape(firstWord(r.spec))}(?![\\w-])`).test(cmd))) return null;
  } else if (deny.length) return null; // a path or site rule: not worked out here

  if (mustAsk || mode === 'plan' || find(rules.ask).length) return null;
  const allow = find(rules.allow);
  if (!allow.length) return null;
  const whole = allow.some((r) => r.spec === undefined);

  if (tool === 'Bash') {
    if (!cmd.trim() || DELETES.test(cmd) || PRIVATE.test(withoutKeyArg(cmd)) || !writesOk(dir, withoutKeyArg(cmd))) return null;
    if (whole) return 'allow';
    // operators inside quotes belong to the argument (ssh host "a && b"); $ and ` still run here inside "..."
    const outside = cmd.replace(/\\[\s\S]|'[^']*'|"(?:[^"\\$`]|\\[\s\S])*"/g, 'Q'); // one pass, left to right, like the shell
    return !/[;&|<>`$()\n"']/.test(outside) && allow.some((r) => bashPattern(r.spec).test(cmd.trim())) ? 'allow' : null;
  }
  if (tool === 'WebFetch' && !whole) {
    let host; try { host = new URL(input.url).hostname; } catch { return null; }
    return allow.some((r) => r.spec === `domain:${host}`) ? 'allow' : null;
  }
  if (!whole) return null;
  if (EDITS.has(tool)) {
    const files = String(input.file_path ?? input.notebook_path ?? '').split(', '); // ChatGPT sends several files in one request
    return files.every((f) => fileOk(dir, f)) ? 'allow' : null;
  }
  if (tool === 'Read' && PRIVATE.test(String(input.file_path ?? ''))) return null;
  return 'allow';
}

// ---------- "Always allow" in the permission window ----------
// The narrowest useful rule for a request, saved in the project's list, so every AI follows it.
const SUBCOMMANDS = new Set(['git', 'npm', 'pnpm', 'yarn', 'docker', 'gh', 'brew', 'cargo', 'go', 'kubectl', 'xcrun', 'pod', 'pip', 'pip3']);
const SSH_VALUE = new Set('BbcDEeFIiJLlmOoPpQRSWw'.split('').map((x) => `-${x}`));

function bashRule(command) {
  const cmd = String(command ?? '').trim();
  if (!cmd || cmd.length > 300 || /[*\n]/.test(cmd)) return null; // "*" in a rule means "anything"
  const words = cmd.split(/\s+/);
  const plain = (w) => /^[\w@.:/~=+,-]+$/.test(w ?? '');
  if (words[0] === 'ssh') { // access to this one server: everything up to its name
    let i = 1;
    while (words[i]?.startsWith('-')) i += SSH_VALUE.has(words[i]) ? 2 : 1;
    if (words[i] && words.slice(1, i + 1).every(plain)) return `Bash(${words.slice(0, i + 1).join(' ')} *)`;
  }
  if (SUBCOMMANDS.has(words[0]) && /^[a-z][\w-]*$/.test(words[1] ?? '')) {
    const n = ['run', 'exec', 'compose', 'simctl'].includes(words[1]) ? 3 : 2; // "npm run build", not every script
    if (words.length >= n && words.slice(0, n).every(plain) && !words[n - 1].startsWith('-')) return `Bash(${words.slice(0, n).join(' ')} *)`;
  }
  return `Bash(${cmd})`; // anything else: this exact command only
}

function ruleFor(tool, input) {
  if (tool === 'Bash') return bashRule(input.command);
  if (EDITS.has(tool)) return 'Edit';
  if (tool === 'WebFetch') { try { return `WebFetch(domain:${new URL(input.url).hostname})`; } catch { return null; } }
  return /^(?:Read|Glob|Grep|WebSearch|Skill|mcp__[\w-]+)$/.test(tool) ? tool : null;
}

/** The rule "Always allow" would save, or null when it would not stop the question (deleting, private files, plan mode...). */
export function alwaysRule(o) {
  const rules = readRules(o.dir);
  const rule = rules && ruleFor(o.tool, o.input ?? {});
  if (!rule || decide({ ...o, rules }) === 'allow') return null;
  return decide({ ...o, rules: { ...rules, allow: [...rules.allow, rule] } }) === 'allow' ? rule : null;
}
