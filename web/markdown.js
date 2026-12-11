// Agentlərin cavablarını (markdown) oxunaqlı göstərir: başlıqlar, qalın/kursiv, `kod`, kod blokları,
// siyahılar, cədvəllər, sitatlar, linklər.
// Təhlükəsizlik: mətn ƏVVƏLCƏ tam escape olunur, sonra yalnız bizim öz teqlərimiz əlavə edilir.
// Linklər yalnız http/https ola bilər və yeni pəncərədə açılır. Agentin mətnindəki HTML heç vaxt icra olunmur.

const esc = (s) => s
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

function inline(text) {
  // `kod` hissələri əvvəlcə çıxarılır ki, içindəki * və [ ] toxunulmasın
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

/** Markdown → təhlükəsiz HTML sətri (yalnız bizim teqlər). */
export function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // kod bloku
    const fence = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      flush();
      const code = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    if (!line.trim()) { flush(); continue; }

    // başlıq
    const h = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) { flush(); const n = Math.min(h[1].length + 2, 6); out.push(`<h${n}>${inline(h[2])}</h${n}>`); continue; }

    // xətt
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); out.push('<hr>'); continue; }

    // cədvəl: | a | b | + ayırıcı sətir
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

    // sitat
    if (/^\s*>/.test(line)) {
      flush();
      const q = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++) q.push(lines[i].replace(/^\s*>\s?/, ''));
      i--;
      out.push(`<blockquote>${q.map(inline).join('<br>')}</blockquote>`);
      continue;
    }

    // siyahı: hər bənd öz işarəsi (•, 1.) və girintisi ilə; davam sətirləri və girintili kod bloku bəndə qoşulur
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
          // bəndin içindəki kod bloku: bəndin girintisi kod sətirlərindən çıxarılır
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

/** Hazır element: <div class="md">…</div> */
export function markdownEl(text, cls = '') {
  const d = document.createElement('div');
  d.className = `md ${cls}`.trim();
  d.innerHTML = renderMarkdown(text);
  return d;
}
