import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSelectionText, formatClip, clipSeparator } from '../extension/lib/text.js';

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
