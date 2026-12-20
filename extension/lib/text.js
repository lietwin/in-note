// Text shaping for clips. Used by the background worker and the side panel.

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
 * Markdown blockquote. With a URL it becomes a cite: "(url)" at the end of the last line.
 * `marked` (highlights) wraps each line in ==…==, Obsidian's highlight syntax, which
 * can't span lines.
 */
export function formatClip(text, { url = null, marked = false } = {}) {
  if (!text) throw new Error('formatClip: nothing to clip');
  const lines = text.split('\n').map((line) => {
    if (!line) return '>';
    return marked ? `> ==${line}==` : `> ${line}`;
  });
  if (url) lines[lines.length - 1] += ` (${url})`;
  return lines.join('\n');
}

/** What to put between the current notepad text and an appended clip: exactly one blank line. */
export function clipSeparator(body) {
  if (body === '' || body.endsWith('\n\n')) return '';
  return body.endsWith('\n') ? '\n' : '\n\n';
}
