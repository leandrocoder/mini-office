// Markdown -> HTML for showing notes rendered (GitHub flavor: tables, task lists, strikethrough,
// bare links). Uses the same parser as the editor, so nothing new is bundled. Every piece of text
// is escaped and raw HTML in the note shows as text, so the result is safe to put in innerHTML.
// Links only keep http(s) and mailto addresses; images show as links (no remote loads).
import { parser as baseParser, GFM } from '@lezer/markdown';

const parser = baseParser.configure(GFM);

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESCAPES[c]);

// Marks of the syntax itself (#, **, `, [, >, -, |): not shown.
const MARKS = new Set([
  'HeaderMark', 'EmphasisMark', 'CodeMark', 'LinkMark', 'QuoteMark', 'ListMark',
  'StrikethroughMark', 'TableDelimiter', 'TaskMarker', 'CodeInfo', 'LinkTitle', 'LinkLabel',
]);

const safeUrl = (url) => (/^(https?:|mailto:)/i.test(url.trim()) ? url.trim() : null);

const children = (node) => {
  const list = [];
  for (let c = node.firstChild; c; c = c.nextSibling) list.push(c);
  return list;
};

// render(text, { tasks }): with tasks, the task list checkboxes are enabled and carry
// data-task="<offset of the [ ] in the text>", so the page can toggle them (see toggleTask).
export function render(text, { tasks = false } = {}) {
  const src = String(text || '');
  const tree = parser.parse(src);
  const slice = (from, to) => src.slice(from, to);

  // The node's text with its children rendered in place and the marks left out.
  function inner(node, from = node.from, to = node.to) {
    let out = '';
    let pos = from;
    for (const child of children(node)) {
      if (child.to <= from || child.from >= to) continue;
      out += esc(slice(pos, child.from));
      out += MARKS.has(child.name) ? '' : el(child);
      pos = child.to;
    }
    return out + esc(slice(pos, to));
  }

  // Only the block children (lists, quotes, the document): the gaps between them are blank.
  const blocks = (node) => children(node).filter((c) => !MARKS.has(c.name)).map(el).join('\n');

  function link(node) {
    const parts = children(node);
    const marks = parts.filter((c) => c.name === 'LinkMark');
    const urlNode = parts.find((c) => c.name === 'URL');
    const label = marks.length >= 2 ? inner(node, marks[0].to, marks[1].from) : esc(slice(node.from, node.to));
    const href = urlNode && safeUrl(slice(urlNode.from, urlNode.to));
    if (!href) return label;
    const title = parts.find((c) => c.name === 'LinkTitle');
    const titleAttr = title ? ` title="${esc(slice(title.from + 1, title.to - 1))}"` : '';
    return `<a href="${esc(href)}"${titleAttr}>${label || esc(href)}</a>`;
  }

  function table(node) {
    const delim = children(node).find((c) => c.name === 'TableDelimiter');
    const aligns = delim
      ? slice(delim.from, delim.to).replace(/^\||\|$/g, '').split('|').map((c) => {
          const s = c.trim();
          if (s.startsWith(':') && s.endsWith(':')) return 'center';
          if (s.endsWith(':')) return 'right';
          return s.startsWith(':') ? 'left' : '';
        })
      : [];
    const row = (r, tag) => {
      const cells = children(r).filter((c) => c.name === 'TableCell');
      const html = aligns.map((align, i) => {
        const style = align ? ` style="text-align:${align}"` : '';
        return `<${tag}${style}>${cells[i] ? inner(cells[i]).trim() : ''}</${tag}>`;
      });
      // Rows with more cells than the header keep them too.
      for (let i = aligns.length; i < cells.length; i++) html.push(`<${tag}>${inner(cells[i]).trim()}</${tag}>`);
      return `<tr>${html.join('')}</tr>`;
    };
    const head = children(node).find((c) => c.name === 'TableHeader');
    const rows = children(node).filter((c) => c.name === 'TableRow');
    return (
      `<table>${head ? `<thead>${row(head, 'th')}</thead>` : ''}` +
      `${rows.length ? `<tbody>${rows.map((r) => row(r, 'td')).join('')}</tbody>` : ''}</table>`
    );
  }

  function code(node) {
    const parts = children(node).filter((c) => c.name === 'CodeText');
    const body = parts.length ? slice(parts[0].from, parts[parts.length - 1].to) : '';
    const info = children(node).find((c) => c.name === 'CodeInfo');
    const lang = info ? ` data-lang="${esc(slice(info.from, info.to))}"` : '';
    return `<pre${lang}><code>${esc(body)}</code></pre>`;
  }

  function el(node) {
    const name = node.name;
    const heading = /^(?:ATX|Setext)Heading(\d)$/.exec(name);
    if (heading) return `<h${heading[1]}>${inner(node).trim()}</h${heading[1]}>`;
    switch (name) {
      case 'Document':
        return blocks(node);
      case 'Paragraph':
        return `<p>${inner(node).trim()}</p>`;
      case 'Blockquote':
        return `<blockquote>${blocks(node)}</blockquote>`;
      case 'BulletList':
        return `<ul>${blocks(node)}</ul>`;
      case 'OrderedList': {
        const mark = node.firstChild?.getChild('ListMark');
        const start = mark ? parseInt(slice(mark.from, mark.to), 10) : 1;
        return `<ol${start !== 1 ? ` start="${start}"` : ''}>${blocks(node)}</ol>`;
      }
      case 'ListItem':
        return `<li>${blocks(node)}</li>`;
      case 'Task': {
        const marker = node.getChild('TaskMarker');
        const done = marker && /x/i.test(slice(marker.from, marker.to));
        const box = tasks && marker ? `data-task="${marker.from}"` : 'disabled';
        return `<label class="md-task"><input type="checkbox" ${box}${done ? ' checked' : ''}> ${inner(node).trim()}</label>`;
      }
      case 'FencedCode':
      case 'CodeBlock':
        return code(node);
      case 'HorizontalRule':
        return '<hr>';
      case 'Table':
        return table(node);
      case 'Emphasis':
        return `<em>${inner(node)}</em>`;
      case 'StrongEmphasis':
        return `<strong>${inner(node)}</strong>`;
      case 'Strikethrough':
        return `<del>${inner(node)}</del>`;
      case 'InlineCode':
        return `<code>${inner(node)}</code>`;
      case 'Link':
      case 'Image':
        return link(node);
      case 'Autolink':
      case 'URL': {
        const raw = name === 'Autolink' ? slice(node.from + 1, node.to - 1) : slice(node.from, node.to);
        const href = safeUrl(/^www\./i.test(raw) ? `https://${raw}` : raw);
        return href ? `<a href="${esc(href)}">${esc(raw)}</a>` : esc(raw);
      }
      case 'HardBreak':
        return '<br>';
      case 'Escape':
        return esc(slice(node.from + 1, node.to));
      case 'Entity': {
        const raw = slice(node.from, node.to);
        return /^&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);$/i.test(raw) ? raw : esc(raw);
      }
      case 'LinkReference':
      case 'CommentBlock':
        return '';
      default:
        return inner(node);
    }
  }

  return el(tree.topNode);
}

// toggleTask(text, offset, done) -> the text with the task marker at offset ("[ ]" or "[x]") set to
// done, or null when there is no marker there anymore (the text changed meanwhile).
export function toggleTask(text, offset, done) {
  const src = String(text || '');
  const at = Number(offset);
  if (!Number.isInteger(at) || !/^\[[ xX]\]$/.test(src.slice(at, at + 3))) return null;
  return src.slice(0, at + 1) + (done ? 'x' : ' ') + src.slice(at + 2);
}
