// When a reply ends, "which files changed" (like in Claude): we collect changes from Claude's Edit/Write/MultiEdit/NotebookEdit
// tools (the worker itself and its helpers) and give a +/− count and a diff for each file.
// Only tools that finished successfully count. Claude does not track changes made with Bash, so they don't show here.
import fs from 'node:fs';
import path from 'node:path';

const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const MAX_LINES_PER_FILE = 400;   // lines shown in the diff
const MAX_TOTAL_CHARS = 120_000;  // total size of one card (the chat is saved to disk)
const CONTEXT = 3;

const lines = (s) => {
  const text = String(s ?? '');
  if (!text) return [];
  const out = text.split('\n');
  if (out.at(-1) === '') out.pop();
  return out;
};

// line-by-line diff (LCS). If it is too big: all old lines "−", all new lines "+".
function diffLines(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  const head = a.slice(0, s).map((t) => [' ', t]);
  const tail = a.slice(ea).map((t) => [' ', t]);
  const A = a.slice(s, ea), B = b.slice(s, eb);
  let mid;
  if (A.length * B.length > 2_000_000) {
    mid = [...A.map((t) => ['-', t]), ...B.map((t) => ['+', t])];
  } else {
    const n = A.length, m = B.length;
    const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    mid = [];
    let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { mid.push([' ', A[i]]); i++; j++; }
      else if (L[i + 1][j] >= L[i][j + 1]) mid.push(['-', A[i++]]);
      else mid.push(['+', B[j++]]);
    }
    while (i < n) mid.push(['-', A[i++]]);
    while (j < m) mid.push(['+', B[j++]]);
  }
  return [...head, ...mid, ...tail];
}

// shortens long unchanged parts with "…" (3 lines are kept around each change)
function trimContext(rows) {
  const keep = rows.map(() => false);
  rows.forEach(([k], i) => {
    if (k === ' ') return;
    for (let d = -CONTEXT; d <= CONTEXT; d++) if (rows[i + d]) keep[i + d] = true;
  });
  const out = [];
  let skipped = false;
  rows.forEach((r, i) => {
    if (keep[i]) { out.push(r); skipped = false; } else if (!skipped) { out.push(['…', '']); skipped = true; }
  });
  return out;
}

export function createChangeTracker(root) {
  const pending = new Map(); // tool_use_id → { file, rows, created }
  let files = new Map();     // file → { path, added, removed, created, rows }
  const rel = (f) => {
    const r = path.relative(root, f);
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : f;
  };

  function onToolUse(block) {
    if (block?.type !== 'tool_use' || !EDIT_TOOLS.has(block.name)) return;
    const input = block.input ?? {};
    const file = input.file_path ?? input.notebook_path;
    if (!file) return;
    let rows = [], created = false;
    if (block.name === 'Edit' && typeof input.diff === 'string') {
      // ChatGPT (Codex) gives the change as a ready unified diff
      created = input.kind === 'add';
      for (const l of input.diff.split('\n')) {
        if (/^(---|\+\+\+|diff |index )/.test(l)) continue;
        if (l.startsWith('@@')) { if (rows.length) rows.push(['…', '']); }
        else if (l.startsWith('+')) rows.push(['+', l.slice(1)]);
        else if (l.startsWith('-')) rows.push(['-', l.slice(1)]);
        else if (l.startsWith(' ')) rows.push([' ', l.slice(1)]);
        else if (created && l) rows.push(['+', l]); // new file: Codex may give the content without markers
      }
    } else if (block.name === 'Edit' || block.name === 'MultiEdit') {
      const edits = block.name === 'Edit' ? [input] : (input.edits ?? []);
      // the tool hasn't run yet: we read the file and apply the change ourselves so the surrounding lines show too
      let before = null;
      try { before = fs.readFileSync(file, 'utf8'); } catch {}
      let after = before;
      for (const e of edits) {
        const old = String(e.old_string ?? ''), neu = String(e.new_string ?? '');
        if (after == null || !old || !after.includes(old)) { after = null; break; }
        after = e.replace_all ? after.split(old).join(neu) : after.replace(old, () => neu);
      }
      if (after != null) rows = diffLines(lines(before), lines(after));
      else {
        // could not read the file: only the changed part
        for (const e of edits) {
          if (rows.length) rows.push(['…', '']);
          rows.push(...diffLines(lines(e.old_string), lines(e.new_string)));
        }
      }
    } else if (block.name === 'Write') {
      // the tool hasn't run yet: we read the old content now
      // (previous: the provider gives the old content itself — another AI's event may arrive after the file is written)
      let old = input.previous ?? null;
      if (!('previous' in input)) try { old = fs.readFileSync(file, 'utf8'); } catch {}
      created = old == null;
      rows = diffLines(lines(old), lines(input.content));
    } else if (block.name === 'NotebookEdit') {
      rows = (input.edit_mode === 'delete' ? [] : lines(input.new_source)).map((t) => ['+', t]);
    }
    pending.set(block.id, { file, rows, created });
  }

  function onToolResult(block) {
    if (block?.type !== 'tool_result') return;
    const p = pending.get(block.tool_use_id);
    if (!p) return;
    pending.delete(block.tool_use_id);
    if (block.is_error) return;
    const f = files.get(p.file) ?? { path: rel(p.file), added: 0, removed: 0, created: p.created, rows: [] };
    for (const [k] of p.rows) { if (k === '+') f.added++; else if (k === '-') f.removed++; }
    const shown = p.created ? p.rows : trimContext(p.rows);
    if (f.rows.length) f.rows.push(['…', '']);
    f.rows.push(...shown);
    files.set(p.file, f);
  }

  // this reply's changes (and reset)
  function take() {
    const list = [...files.values()];
    files = new Map();
    let budget = MAX_TOTAL_CHARS;
    return list.map((f) => {
      let rows = f.rows.slice(0, MAX_LINES_PER_FILE);
      let truncated = f.rows.length > rows.length;
      rows = rows.map(([k, t]) => [k, t.length > 400 ? `${t.slice(0, 400)}…` : t]);
      const size = rows.reduce((n, [, t]) => n + t.length + 2, 0);
      if (size > budget) { rows = []; truncated = true; }
      budget -= Math.min(size, budget);
      return { path: f.path, added: f.added, removed: f.removed, created: f.created, rows, truncated };
    });
  }

  return {
    observe(m) {
      const content = m?.message?.content;
      if (!Array.isArray(content)) return;
      if (m.type === 'assistant') content.forEach(onToolUse);
      else if (m.type === 'user') content.forEach(onToolResult);
    },
    take,
  };
}
