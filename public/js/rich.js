// Enough markdown for what agents write: paragraphs, headings, lists, code, tables, bold and links.
// Every piece of text is escaped before mark-up goes around it, so a report cannot bring its own.
import { esc, raw } from './dom.js';

function inline(text) {
  // Code is taken out first: nothing inside it is read as anything else.
  return text
    .split(/(`[^`\n]+`)/)
    .map((part, i) =>
      i % 2
        ? `<code>${esc(part.slice(1, -1))}</code>`
        : esc(part)
            .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
            .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a class="link" href="$2" target="_blank" rel="noopener">$1</a>'),
    )
    .join('');
}

const ITEM = /^(\s*)(?:[-*•]|(\d+)[.)])\s+(.*)$/;
const RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));

export function rich(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let words = [];
  let list = null;
  const endWords = () => {
    if (words.length) out.push(`<p>${words.map(inline).join('<br>')}</p>`);
    words = [];
  };
  const endList = () => {
    if (list) out.push(`<${list.tag}>${list.items.map((i) => `<li${i.at ? ` value="${i.at}"` : ''}${i.deep ? ' class="deep"' : ''}>${i.lines.map(inline).join('<br>')}</li>`).join('')}</${list.tag}>`);
    list = null;
  };
  const end = () => {
    endWords();
    endList();
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      end();
      const body = [];
      for (i += 1; i < lines.length && !lines[i].trim().startsWith(fence[1]); i += 1) body.push(lines[i]);
      out.push(`<pre class="code">${esc(body.join('\n'))}</pre>`);
      continue;
    }
    if (!line.trim()) {
      // A list goes on over an empty line when the next line is one of its items.
      endWords();
      if (list && !ITEM.test(lines[i + 1] || '')) endList();
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      end();
      out.push(`<h4>${inline(heading[1].replace(/\s+#+$/, ''))}</h4>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      end();
      continue;
    }
    if (line.includes('|') && RULE.test(lines[i + 1] || '') && lines[i + 1].includes('-')) {
      end();
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i += 1) rows.push(cells(lines[i]));
      i -= 1;
      out.push(`<div class="scroll-x"><table class="tbl"><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, k) => `<td>${r[k] || ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const item = line.match(ITEM);
    if (item) {
      endWords();
      const deep = item[1].length > 1;
      const tag = item[2] ? 'ol' : 'ul';
      // A deeper item stays in the list it is under, whatever its own mark is.
      if (list && list.tag !== tag && !deep) endList();
      list ||= { tag, items: [] };
      list.items.push({ deep, at: list.tag === 'ol' && item[2] && !deep ? Number(item[2]) : 0, lines: [item[3]] });
      continue;
    }
    // An indented line under an item belongs to it.
    if (list && /^\s{2,}/.test(line)) {
      list.items.at(-1).lines.push(line.trim());
      continue;
    }
    endList();
    words.push(line.trimEnd());
  }
  end();
  return raw(`<div class="rich">${out.join('')}</div>`);
}
