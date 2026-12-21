import { test } from 'node:test';
import assert from 'node:assert/strict';
import '../extension/page/anchor.js';

const { buildQuote, locate } = globalThis.InNoteAnchor;

const PAGE = 'Intro. Before A: The same sentence appears twice. After A. Before B: The same sentence appears twice. After B.';
const SENTENCE = 'The same sentence appears twice.';

test('buildQuote stores exact text, 32 chars of context and a position hint', () => {
  const start = PAGE.lastIndexOf(SENTENCE);
  const quote = buildQuote(PAGE, start, start + SENTENCE.length);
  assert.equal(quote.exact, SENTENCE);
  assert.equal(quote.prefix, PAGE.slice(start - 32, start));
  assert.equal(quote.suffix, ' After B.');
  assert.equal(quote.startHint, start);
});

test('buildQuote rejects empty or out-of-range offsets', () => {
  assert.throws(() => buildQuote(PAGE, 5, 5), RangeError);
  assert.throws(() => buildQuote(PAGE, 0, PAGE.length + 1), RangeError);
});

test('locate picks the repeated sentence whose surroundings match', () => {
  const start = PAGE.lastIndexOf(SENTENCE);
  const quote = buildQuote(PAGE, start, start + SENTENCE.length);
  assert.deepEqual(locate(PAGE, quote), { start, end: start + SENTENCE.length });
});

test('locate still finds the right repeat after text is inserted before it', () => {
  const start = PAGE.lastIndexOf(SENTENCE);
  const quote = buildQuote(PAGE, start, start + SENTENCE.length);
  const edited = `New banner text. ${PAGE}`;
  const newStart = edited.lastIndexOf(SENTENCE);
  assert.deepEqual(locate(edited, quote), { start: newStart, end: newStart + SENTENCE.length });
});

test('locate returns null when the exact text is gone', () => {
  const quote = buildQuote(PAGE, 0, 6);
  assert.equal(locate(PAGE.replace('Intro.', 'Preface.'), quote), null);
});

test('locate returns null for an empty quote', () => {
  assert.equal(locate(PAGE, { exact: '' }), null);
});
