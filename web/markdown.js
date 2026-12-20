// Renders agent replies (markdown) in a readable way: headings, bold/italic, `code`, code blocks,
// lists, tables, quotes, links.
// Safety: the text is FIRST fully escaped, then only our own tags are added.
// Links can only be http/https and open in a new window. HTML in the agent's text is never executed.

const esc = (s) => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function inline(text) {
  // `code` parts are pulled out first so the * and [ ] inside them are left alone
  const codes = [];
  let s = text.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
  s = s.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}

const LIST = /^(\s*)([-*+•]|\d+[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => inline(c.trim().replace(/\\\|/g, '|')));

/** Markdown → safe HTML string (only our own tags). */
export function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // code block
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }

    // heading
    const h = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) { flush(); const n = Math.min(h[1].length + 2, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }

    // horizontal rule
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }

    // table: | a | b | + separator line
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      flush();
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      out.push(`<div class="md-table"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead>`
        + `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }

    // quote
    if (/^\s*>/.test(line)) {
      flush();
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      i--;
      out.push(`<blockquote>${q.map(inline).join('<br>')}</blockquote>`);
      continue;
    }

    // list: each item keeps its own marker (•, 1.) and indent; continuation lines and indented code blocks join the item
    if (LIST.test(line)) {
      flush();
      const items = [];
      for (; i < lines.length; i++) {
        const m = LIST.exec(lines[i]);
        const f = items.length && /^(\s+)(```|~~~)/.exec(lines[i]);
        if (m) {
          const depth = Math.min(Math.floor(m[1].replace(/\t/g, '  ').length / 2), 4);
          items.push({ depth, mark: /\d/.test(m[2]) ? esc(m[2]) : '•', text: [m[3]] });
        } else if (f) {
          // code block inside an item: the item's indent is removed from the code lines
          const code = [];
          for (i++; i < lines.length && !lines[i].trim().startsWith(f[2]); i++) {
            code.push(lines[i].startsWith(f[1]) ? lines[i].slice(f[1].length) : lines[i].trimStart());
          }
          items[items.length - 1].text.push({ code: code.join('\n') });
        } else if (lines[i].trim() && /^\s+/.test(lines[i]) && items.length) {
          items[items.length - 1].text.push(lines[i].trim());
        } else break;
      }
      i--;
      const body = (parts) => parts.map((p, k) => (typeof p === 'string'
        ? (k && typeof parts[k - 1] === 'string' ? '<br>' : '') + inline(p)
        : `<pre><code>${esc(p.code)}</code></pre>`)).join('');
      out.push(`<div class="md-list">${items.map((it) =>
        `<div class="md-li" style="--d:${it.depth}"><span class="md-mark">${it.mark}</span><span>${body(it.text)}</span></div>`).join('')}</div>`);
      continue;
    }

    para.push(line);
  }
  flush();
  return out.join('');
}

// ---------- copy ----------
// Lists are flex <div>s, so the browser's own copy puts "1." and the item's text on separate lines with empty
// lines between them. When the copied part touches a rendered reply (.md), the plain text is built here instead:
// "1. text" on one line, "• " for bullets, one empty line between paragraphs, tables as "a | b".
const SKIP = new Set(['BUTTON', 'svg', 'SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT']);
const PARA = new Set(['P', 'PRE', 'BLOCKQUOTE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'HR']);
const BLOCK = new Set(['DIV', 'LI', 'UL', 'OL', 'TR', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'DETAILS', 'SUMMARY']);

export function plainText(root) {
  let out = '';
  const gap = (n) => { // make the text end with n line breaks (none at the very start)
    if (!out) return;
    out = out.replace(/[ \t]+$/, '');
    const have = /\n*$/.exec(out)[0].length;
    if (have < n) out += '\n'.repeat(n - have);
  };
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      const t = pre ? node.data : node.data.replace(/\s+/g, ' ');
      out += /\n$/.test(out) && !pre ? t.replace(/^ /, '') : t;
      return;
    }
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    const tag = node.tagName;
    if (tag && SKIP.has(tag)) return;
    if (tag === 'BR') { out += '\n'; return; }
    const cls = node.classList;
    if (cls?.contains('md-li')) {
      gap(1);
      out += '  '.repeat(Number(node.style.getPropertyValue('--d')) || 0);
      for (const c of node.childNodes) {
        walk(c, pre);
        if (c.classList?.contains('md-mark')) out += ' ';
      }
      gap(1);
      return;
    }
    if (tag === 'TD' || tag === 'TH') {
      if (node.previousElementSibling) out += ' | ';
      for (const c of node.childNodes) walk(c, pre);
      return;
    }
    if (tag === 'HR') { gap(2); out += '---'; gap(2); return; }
    const para = (tag && PARA.has(tag)) || cls?.contains('md-list') || cls?.contains('md');
    const block = para || (tag && BLOCK.has(tag));
    if (block) gap(para ? 2 : 1);
    for (const c of node.childNodes) walk(c, pre || tag === 'PRE');
    if (block) gap(para ? 2 : 1);
  };
  walk(root, false);
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

if (typeof document !== 'undefined' && !globalThis.__mdCopy) {
  globalThis.__mdCopy = true;
  document.addEventListener('copy', (e) => {
    const sel = document.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !e.clipboardData) return;
    const range = sel.getRangeAt(0);
    const anc = range.commonAncestorContainer;
    const ancEl = anc.nodeType === 1 ? anc : anc.parentElement;
    if (ancEl?.closest('textarea, input, [contenteditable="true"]')) return;
    const frag = range.cloneContents();
    if (!ancEl?.closest('.md') && !frag.querySelector?.('.md')) return;
    // keep the item's marker and indent when the copy starts inside one list item
    const li = ancEl?.closest('.md-li');
    let root = frag;
    if (li) {
      const wrap = li.cloneNode(false);
      wrap.append(frag);
      root = wrap;
    }
    const text = plainText(root);
    if (!text) return;
    const box = document.createElement('div');
    box.append(range.cloneContents());
    e.clipboardData.setData('text/plain', text);
    e.clipboardData.setData('text/html', box.innerHTML);
    e.preventDefault();
  });
}

/** Ready element: <div class="md">…</div> */
export function markdownEl(text, cls = '') {
  const d = document.createElement('div');
  d.className = `md ${cls}`.trim();
  d.innerHTML = renderMarkdown(text);
  return d;
}
