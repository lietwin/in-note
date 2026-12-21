// Text shaping for clips (SPEC §5.2). Used by the background worker and the side panel.

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF]/g;

/** Clean selected page text: keep line breaks, collapse spaces, drop invisible characters. */
export function normalizeSelectionText(raw) {
  if (typeof raw !== 'string') throw new TypeError('normalizeSelectionText: expected a string');
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(ZERO_WIDTH, '')
    .replace(/\u00A0/g, ' ')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Escape what Markdown would read as structure at the start of a quoted line, so a quoted
 * "# Title" or "- item" stays text.
 */
export function escapeLineStart(line) {
  if (/^([-=_*])\1{2,}\s*$/.test(line)) return `\\${line}`;
  if (/^(#|>|\||```|~~~)/.test(line)) return `\\${line}`;
  if (/^[-+*](\s|$)/.test(line)) return `\\${line}`;
  const ordered = /^(\d{1,9})([.)])(\s|$)/.exec(line);
  if (ordered) return `${ordered[1]}\\${line.slice(ordered[1].length)}`;
  return line;
}

/**
 * Neutralise markup inside clipped page text, so a quote can't turn into live HTML, a remote
 * image (tracking pixel) or a wiki link when the notes are opened in a Markdown app (SPEC §5.2):
 * tag-like "<", image "![" and wiki "[[". Backslashes before punctuation are doubled first,
 * so page text can't cancel these escapes.
 */
export function escapeInlineMarkup(line) {
  return line
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\')
    .replace(/<(?=[A-Za-z/!?])/g, '\\<')
    .replace(/!\[/g, '!\\[')
    .replace(/\[\[/g, '\\[[');
}

/**
 * Markdown blockquote. With a URL it becomes a cite: "(url)" at the end of the last line.
 * `marked` (highlights) wraps each line in ==…==, Obsidian's highlight syntax, which
 * can't span lines.
 */
export function formatClip(text, { url = null, marked = false } = {}) {
  if (!text) throw new Error('formatClip: nothing to clip');
  const lines = text.split('\n').map((line) => {
    if (!line) return '>';
    const safe = escapeLineStart(escapeInlineMarkup(line));
    return marked ? `> ==${safe}==` : `> ${safe}`;
  });
  if (url) lines[lines.length - 1] += ` (${url})`;
  return lines.join('\n');
}

/** What to put between the current notepad text and an appended clip: exactly one blank line. */
export function clipSeparator(body) {
  if (body === '' || body.endsWith('\n\n')) return '';
  return body.endsWith('\n') ? '\n' : '\n\n';
}
