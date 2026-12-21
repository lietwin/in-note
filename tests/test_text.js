import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSelectionText, formatClip, clipSeparator, escapeLineStart, escapeInlineMarkup } from '../extension/lib/text.js';

test('normalizeSelectionText keeps line breaks and collapses spaces', () => {
  assert.equal(normalizeSelectionText('  Sea   levels\trose \r\nby 3.7 mm  '), 'Sea levels rose\nby 3.7 mm');
});

test('normalizeSelectionText drops zero-width characters and turns nbsp into spaces', () => {
  assert.equal(normalizeSelectionText('a\u200Bb\u00A0c\uFEFF'), 'ab c');
});

test('normalizeSelectionText keeps at most one blank line', () => {
  assert.equal(normalizeSelectionText('one\n\n\n\n two'), 'one\n\ntwo');
});

test('normalizeSelectionText rejects non-strings', () => {
  assert.throws(() => normalizeSelectionText(undefined), TypeError);
});

test('formatClip without URL is a blockquote (Copy)', () => {
  assert.equal(formatClip('Sea levels rose.'), '> Sea levels rose.');
});

test('formatClip with URL puts (url) at the end of the last line (Cite)', () => {
  assert.equal(
    formatClip('First.\n\nSecond.', { url: 'https://example.org/a' }),
    '> First.\n>\n> Second. (https://example.org/a)',
  );
});

test('formatClip marked wraps each line in ==…== before the URL (Highlight)', () => {
  assert.equal(
    formatClip('First.\n\nSecond.', { url: 'https://example.org/a', marked: true }),
    '> ==First.==\n>\n> ==Second.== (https://example.org/a)',
  );
});

test('formatClip refuses empty text', () => {
  assert.throws(() => formatClip(''), /nothing to clip/);
});

test('clipSeparator leaves exactly one blank line before a clip', () => {
  assert.equal(clipSeparator(''), '');
  assert.equal(clipSeparator('note'), '\n\n');
  assert.equal(clipSeparator('note\n'), '\n');
  assert.equal(clipSeparator('note\n\n'), '');
});

test('escapeLineStart keeps Markdown structure characters as text', () => {
  assert.equal(escapeLineStart('# Title'), '\\# Title');
  assert.equal(escapeLineStart('- item'), '\\- item');
  assert.equal(escapeLineStart('* item'), '\\* item');
  assert.equal(escapeLineStart('+ item'), '\\+ item');
  assert.equal(escapeLineStart('> quoted'), '\\> quoted');
  assert.equal(escapeLineStart('| a | b |'), '\\| a | b |');
  assert.equal(escapeLineStart('```js'), '\\```js');
  assert.equal(escapeLineStart('---'), '\\---');
  assert.equal(escapeLineStart('12. Twelfth'), '12\\. Twelfth');
  assert.equal(escapeLineStart('3) Third'), '3\\) Third');
});

test('escapeLineStart leaves ordinary lines alone', () => {
  assert.equal(escapeLineStart('Sea levels rose.'), 'Sea levels rose.');
  assert.equal(escapeLineStart('-5 degrees'), '-5 degrees');
  assert.equal(escapeLineStart('2026 was warm.'), '2026 was warm.');
  assert.equal(escapeLineStart('#hashtag'), '\\#hashtag');
});

test('formatClip escapes structure inside quotes, before marking', () => {
  assert.equal(formatClip('# Heading\n- point', { url: 'https://e.org' }), '> \\# Heading\n> \\- point (https://e.org)');
  assert.equal(formatClip('# Heading', { marked: true }), '> ==\\# Heading==');
});

test('escapeInlineMarkup neutralises HTML tags, remote images and wiki links', () => {
  assert.equal(escapeInlineMarkup('a <img src=x onerror=alert(1)> b'), 'a \\<img src=x onerror=alert(1)> b');
  assert.equal(escapeInlineMarkup('</script><!-- c --><?xml'), '\\</script>\\<!-- c -->\\<?xml');
  assert.equal(escapeInlineMarkup('see ![](https://tracker.example/p.gif)'), 'see !\\[](https://tracker.example/p.gif)');
  assert.equal(escapeInlineMarkup('a [[Secret note]]'), 'a \\[[Secret note]]');
  assert.equal(escapeInlineMarkup('<https://autolink.example>'), '\\<https://autolink.example>');
});

test('escapeInlineMarkup leaves ordinary text alone', () => {
  assert.equal(escapeInlineMarkup('2 < 3 and 5 > 4'), '2 < 3 and 5 > 4');
  assert.equal(escapeInlineMarkup('C:\\Users\\me'), 'C:\\Users\\me');
  assert.equal(escapeInlineMarkup('a [link] and !important'), 'a [link] and !important');
});

test('escapeInlineMarkup: page backslashes cannot cancel the escapes', () => {
  assert.equal(escapeInlineMarkup('\\<img src=x>'), '\\\\\\<img src=x>');
  assert.equal(escapeInlineMarkup('\\![x](y)'), '\\\\!\\[x](y)');
});

test('formatClip neutralises inline markup in quotes, highlights and cites', () => {
  assert.equal(formatClip('<b>bold</b>', { url: 'https://e.org' }), '> \\<b>bold\\</b> (https://e.org)');
  assert.equal(formatClip('![x](https://t.example/p)', { marked: true }), '> ==!\\[x](https://t.example/p)==');
  assert.equal(formatClip('<div>\n# Title'), '> \\<div>\n> \\# Title');
});
