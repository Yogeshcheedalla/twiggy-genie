/* Markdown for the reply bubble.
 *
 * Model replies arrive as markdown: `**Breakfast options**`, bullet lists and pipe
 * tables. The bubble used to print that literally, so a reader saw asterisks and a
 * row of pipes instead of an answer. This turns the reply into HTML the bubble can
 * take, with two rules that decide the shape:
 *
 *   1. Escape first, format second. Every character the model wrote is escaped
 *      before any tag is added, so a reply can never inject markup.
 *   2. A table becomes a list of rows, one line per row. The bubble is 390px wide
 *      on a phone and a four-column table is not readable there; the same rows as
 *      "name, then the facts about it" are.
 *
 * Anything left over that only looked like formatting - a stray `*`, an unmatched
 * `|` - is dropped rather than shown.
 */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** Inline formatting inside one line or one table cell. */
export function inline(raw) {
  let text = escapeHtml(raw);

  // Code spans first: their contents must not be read as emphasis.
  const code = [];
  text = text.replace(/`([^`]+)`/g, (_, span) => {
    code.push(span);
    return `\u0000${code.length - 1}\u0000`;
  });

  // Links: only http(s) and site-relative targets, so `javascript:` cannot ride in.
  text = text.replace(
    /\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g,
    (_, label, href) => `<a href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`,
  );

  text = text.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  text = text.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  text = text.replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  text = text.replace(/(^|[\s(])_([^_\s][^_]*)_/g, '$1<em>$2</em>');

  // Whatever is left was decoration, not formatting.
  text = text.replace(/[*|]+/g, ' ').replace(/ {2,}/g, ' ');

  return text.replace(/\u0000(\d+)\u0000/g, (_, index) => `<code>${code[Number(index)]}</code>`).trim();
}

const isSeparator = (line) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line);

function cells(line) {
  const parts = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|');
  return parts.map((cell) => cell.trim());
}

/** A pipe table as rows: the first cell names the row, the rest are the facts. */
function table(rows) {
  const html = rows
    .filter((row) => row.some((cell) => cell))
    .map((row) => {
      const [title, ...rest] = row;
      const facts = rest.filter(Boolean).join(' · ');
      const restHtml = facts ? `<span class="md-rest">${inline(facts)}</span>` : '';
      return `<div class="md-row"><span class="md-title">${inline(title)}</span>${restHtml}</div>`;
    })
    .join('');
  return `<div class="md-table">${html}</div>`;
}

/** Render one reply. Returns an HTML string with everything escaped. */
export function renderMarkdown(input) {
  const lines = String(input ?? '').replace(/\r\n?/g, '\n').replace(/\t/g, '  ').split('\n');
  const out = [];
  let paragraph = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    paragraph = [];
  };

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const line = raw.trim();

    if (!line) {
      flushParagraph();
      i += 1;
      continue;
    }

    // A pipe table: a row of headers, then a dashes row, then the data.
    if (line.includes('|') && i + 1 < lines.length && isSeparator(lines[i + 1])) {
      flushParagraph();
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(cells(lines[i]));
        i += 1;
      }
      out.push(table(rows));
      continue;
    }

    if (/^([-*_])\1{2,}$/.test(line)) {
      flushParagraph();
      i += 1;
      continue;
    }

    const heading = line.match(/^#{1,6}\s+(.*)$/);
    if (heading) {
      flushParagraph();
      out.push(`<p class="md-h">${inline(heading[1])}</p>`);
      i += 1;
      continue;
    }

    if (/^[-*+•]\s+/.test(line)) {
      flushParagraph();
      const items = [];
      while (i < lines.length && /^\s*[-*+•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+•]\s+/, ''));
        i += 1;
      }
      out.push(`<ul>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`);
      continue;
    }

    if (/^\d{1,2}[.)]\s+/.test(line)) {
      flushParagraph();
      const items = [];
      while (i < lines.length && /^\s*\d{1,2}[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d{1,2}[.)]\s+/, ''));
        i += 1;
      }
      out.push(`<ol>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ol>`);
      continue;
    }

    paragraph.push(line.replace(/^>\s?/, ''));
    i += 1;
  }

  flushParagraph();
  return out.join('');
}
