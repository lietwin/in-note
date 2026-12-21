// Read view (SPEC D15): turns a notepad's Markdown into a small, fixed syntax tree. The panel
// builds DOM from this tree with createElement/textContent only, so page text that ended up in
// a note can never become live markup (SPEC §9, risk R1). Pure: no DOM here.

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);
const PUNCTUATION = /[!-/:-@[-`{-~]/;
const MAX_INLINE_LINE = 10_000;
const MAX_DEPTH = 6;

/** The URL to put in an href, or null when it must stay text (javascript:, data:, file:, …). */
export function safeHref(url) {
  if (typeof url !== 'string' || !url) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  return SAFE_SCHEMES.has(parsed.protocol) ? parsed.href : null;
}

/** Host shown next to a link: the real one, as Chrome parses it (look-alikes stay as xn--…). */
function linkHost(href) {
  const parsed = new URL(href);
  return parsed.protocol === 'mailto:' ? parsed.pathname : parsed.hostname;
}

function decodeForDisplay(url) {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

// ---------------------------------------------------------------------------------------
// Inline: text, strong, em, code, mark, link.

function pushText(nodes, text) {
  if (!text) return;
  const last = nodes[nodes.length - 1];
  if (last?.type === 'text') last.text += text;
  else nodes.push({ type: 'text', text });
}

function link(href, children) {
  return { type: 'link', href, host: linkHost(href), children };
}

const BARE_URL = /^https?:\/\/[^\s<>]+/;

/** Drops trailing punctuation and unbalanced ")" from a bare URL: "(see https://x.org/a)." */
function trimUrlEnd(url) {
  let trimmed = url;
  for (;;) {
    const opens = (trimmed.match(/\(/g) ?? []).length;
    const closes = (trimmed.match(/\)/g) ?? []).length;
    if (/[.,;:!?'"]$/.test(trimmed) || (trimmed.endsWith(')') && closes > opens)) trimmed = trimmed.slice(0, -1);
    else return trimmed;
  }
}

/** Closing delimiter for a span opened at `from`, skipping backslash escapes. -1 if none. */
function findClose(text, delimiter, from) {
  for (let i = from; i <= text.length - delimiter.length; i++) {
    if (text[i] === '\\') {
      i++;
      continue;
    }
    if (text.startsWith(delimiter, i)) return i;
  }
  return -1;
}

export function parseInline(text, depth = 0) {
  const nodes = [];
  if (depth > MAX_DEPTH || text.length > MAX_INLINE_LINE) {
    pushText(nodes, text);
    return nodes;
  }
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i);

    if (ch === '\\' && i + 1 < text.length && PUNCTUATION.test(text[i + 1])) {
      pushText(nodes, text[i + 1]);
      i += 2;
      continue;
    }
    if (ch === '`') {
      const close = text.indexOf('`', i + 1);
      if (close > i + 1) {
        nodes.push({ type: 'code', text: text.slice(i + 1, close) });
        i = close + 1;
        continue;
      }
    }
    const span = [
      ['==', 'mark'],
      ['**', 'strong'],
    ].find(([delimiter]) => rest.startsWith(delimiter));
    if (span) {
      const [delimiter, type] = span;
      const close = findClose(text, delimiter, i + delimiter.length);
      if (close > i + delimiter.length) {
        nodes.push({ type, children: parseInline(text.slice(i + delimiter.length, close), depth + 1) });
        i = close + delimiter.length;
        continue;
      }
    }
    if (ch === '*' && text[i + 1] && text[i + 1] !== ' ' && text[i + 1] !== '*') {
      const close = findClose(text, '*', i + 1);
      if (close > i + 1 && text[close - 1] !== ' ') {
        nodes.push({ type: 'em', children: parseInline(text.slice(i + 1, close), depth + 1) });
        i = close + 1;
        continue;
      }
    }
    if (ch === '[') {
      const labelEnd = findClose(text, ']', i + 1);
      const target = labelEnd > i && text[labelEnd + 1] === '(' ? /^\(([^\s()]+)\)/.exec(text.slice(labelEnd + 1)) : null;
      if (target) {
        const href = safeHref(target[1]);
        const label = parseInline(text.slice(i + 1, labelEnd), depth + 1);
        if (href) nodes.push(link(href, label));
        else {
          // Unsafe or invalid target: keep everything visible as plain text.
          pushText(nodes, text.slice(i, labelEnd + 1 + target[0].length));
        }
        i = labelEnd + 1 + target[0].length;
        continue;
      }
    }
    if ((ch === 'h' || ch === 'H') && (i === 0 || /[\s(]/.test(text[i - 1]))) {
      const bare = BARE_URL.exec(rest);
      if (bare) {
        const url = trimUrlEnd(bare[0]);
        const href = safeHref(url);
        if (href) {
          nodes.push(link(href, [{ type: 'text', text: decodeForDisplay(url) }]));
          i += url.length;
          continue;
        }
      }
    }
    pushText(nodes, ch);
    i++;
  }
  return nodes;
}

// ---------------------------------------------------------------------------------------
// Blocks: heading, paragraph, quote (with cite source), list, code, rule.

const FENCE = /^(```|~~~)/;
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^([-*_])(\s*\1){2,}\s*$/;
const LIST_ITEM = /^\s{0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/;
// "… (URL)" at the end of a quote: the cite source written by formatClip (SPEC §5.2).
const CITE = /^(.*?)\s\(([a-z][a-z0-9+.-]*:[^\s()]+)\)$/i;

function isBlockStart(line) {
  return FENCE.test(line) || HEADING.test(line) || RULE.test(line) || line.startsWith('>') || LIST_ITEM.test(line);
}

function quoteBlock(contentLines) {
  let source = null;
  const lines = [...contentLines];
  for (let last = lines.length - 1; last >= 0; last--) {
    if (!lines[last].trim()) continue;
    const cite = CITE.exec(lines[last]);
    if (cite) {
      const href = safeHref(cite[2]);
      source = { url: cite[2], href, label: href ? linkHost(href) : decodeForDisplay(cite[2]) };
      lines[last] = cite[1];
    }
    break;
  }
  const paragraphs = [];
  let current = [];
  for (const line of lines) {
    if (line.trim()) current.push(parseInline(line));
    else if (current.length) {
      paragraphs.push(current);
      current = [];
    }
  }
  if (current.length) paragraphs.push(current);
  return { type: 'quote', paragraphs, source };
}

/** Parses notepad Markdown into blocks. Never throws on any string. */
export function parseNotes(markdown) {
  if (typeof markdown !== 'string') throw new TypeError('parseNotes: expected a string');
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith(fence[1])) body.push(lines[i++]);
      i++;
      blocks.push({ type: 'code', text: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, children: parseInline(heading[2]) });
      i++;
      continue;
    }
    if (RULE.test(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }
    if (line.startsWith('>')) {
      const content = [];
      while (i < lines.length && lines[i].startsWith('>')) content.push(lines[i++].replace(/^> ?/, ''));
      blocks.push(quoteBlock(content));
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = /\d/.test(item[1]);
      const items = [];
      while (i < lines.length) {
        const next = LIST_ITEM.exec(lines[i]);
        if (!next || /\d/.test(next[1]) !== ordered) break;
        items.push(parseInline(next[2]));
        i++;
      }
      blocks.push({ type: 'list', ordered, start: ordered ? Number.parseInt(item[1], 10) : 1, items });
      continue;
    }
    const paragraph = [];
    while (i < lines.length && lines[i].trim() && (paragraph.length === 0 || !isBlockStart(lines[i]))) {
      paragraph.push(parseInline(lines[i]));
      i++;
    }
    blocks.push({ type: 'paragraph', lines: paragraph });
  }
  return blocks;
}
