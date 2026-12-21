import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseNotes, parseInline, safeHref } from '../extension/lib/render.js';

const text = (t) => ({ type: 'text', text: t });

test('a cite becomes a quote card with its source', () => {
  const [quote] = parseNotes('> Sea levels rose. (https://en.wikipedia.org/wiki/Sea_level_rise)');
  assert.equal(quote.type, 'quote');
  assert.deepEqual(quote.paragraphs, [[[text('Sea levels rose.')]]]);
  assert.deepEqual(quote.source, {
    url: 'https://en.wikipedia.org/wiki/Sea_level_rise',
    href: 'https://en.wikipedia.org/wiki/Sea_level_rise',
    label: 'en.wikipedia.org',
  });
});

test('a highlight clip renders as a marked quote with its source', () => {
  const [quote] = parseNotes('> ==First.==\n>\n> ==Second.== (https://e.org/a)');
  assert.deepEqual(quote.paragraphs, [
    [[{ type: 'mark', children: [text('First.')] }]],
    [[{ type: 'mark', children: [text('Second.')] }]],
  ]);
  assert.equal(quote.source.label, 'e.org');
});

test('a copy (no URL) is a quote without source; "(not a url)" stays text', () => {
  assert.equal(parseNotes('> Just a quote.')[0].source, null);
  const [quote] = parseNotes('> see (this part)');
  assert.equal(quote.source, null);
  assert.deepEqual(quote.paragraphs, [[[text('see (this part)')]]]);
});

test('a cite of a non-web address shows the address as text, not a link', () => {
  const [quote] = parseNotes('> Google Chrome (chrome://version/)');
  assert.deepEqual(quote.source, { url: 'chrome://version/', href: null, label: 'chrome://version/' });
});

test('escapes written by formatClip read back as the original characters', () => {
  const [para] = parseNotes('\\# Title \\<img src=x> !\\[a](b) \\[[note]] 12\\. x');
  assert.equal(para.type, 'paragraph');
  assert.deepEqual(para.lines, [[text('# Title <img src=x> ![a](b) [[note]] 12. x')]]);
});

test('typed Markdown: headings, lists, code, rule, emphasis, inline code', () => {
  const blocks = parseNotes('# Notes\n\n- one\n- **two**\n\n1. first\n2. *second*\n\n```\n<b>raw</b>\n```\n\n---\n\nuse `npm test`');
  assert.deepEqual(blocks.map((b) => b.type), ['heading', 'list', 'list', 'code', 'rule', 'paragraph']);
  assert.equal(blocks[0].level, 1);
  assert.deepEqual(blocks[1].items[1], [{ type: 'strong', children: [text('two')] }]);
  assert.equal(blocks[2].ordered, true);
  assert.deepEqual(blocks[2].items[1], [{ type: 'em', children: [text('second')] }]);
  assert.equal(blocks[3].text, '<b>raw</b>');
  assert.deepEqual(blocks[5].lines[0], [text('use '), { type: 'code', text: 'npm test' }]);
});

test('paragraph line breaks are kept', () => {
  assert.deepEqual(parseNotes('line one\nline two')[0].lines, [[text('line one')], [text('line two')]]);
});

test('links: safe schemes become links with the real host', () => {
  assert.deepEqual(parseInline('[docs](https://example.org/a)'), [
    { type: 'link', href: 'https://example.org/a', host: 'example.org', children: [text('docs')] },
  ]);
  const [bare] = parseInline('https://xn--80ak6aa92e.com/login');
  assert.equal(bare.host, 'xn--80ak6aa92e.com');
});

test('bare URLs drop trailing punctuation and unbalanced parentheses', () => {
  const nodes = parseInline('(see https://e.org/a_(b)/c.) done');
  assert.deepEqual(nodes, [
    text('(see '),
    { type: 'link', href: 'https://e.org/a_(b)/c', host: 'e.org', children: [text('https://e.org/a_(b)/c')] },
    text('.) done'),
  ]);
});

test('unsafe link targets stay visible as plain text', () => {
  for (const target of ['javascript:alert(1)', 'data:text/html,<b>x</b>', 'file:///etc/passwd', 'vbscript:x', 'JaVaScRiPt:alert(1)']) {
    const nodes = parseInline(`[click](${target})`);
    assert.ok(nodes.every((n) => n.type !== 'link'), target);
  }
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref(' javascript:alert(1)'), null);
  assert.equal(safeHref('https://e.org'), 'https://e.org/');
  assert.equal(safeHref('mailto:a@e.org'), 'mailto:a@e.org');
});

test('HTML in notes is only ever text', () => {
  const blocks = parseNotes('<img src=x onerror=alert(1)>\n<script>alert(1)</script>');
  const flat = JSON.stringify(blocks);
  assert.ok(!flat.includes('"type":"html"'));
  assert.deepEqual(blocks[0].lines[0], [text('<img src=x onerror=alert(1)>')]);
});

test('parseNotes rejects non-strings', () => {
  assert.throws(() => parseNotes(undefined), TypeError);
});

// Property test: random and hostile input never throws and only yields known node types and
// safe link targets (risk R9).
const BLOCK_TYPES = new Set(['heading', 'paragraph', 'quote', 'list', 'code', 'rule']);
const INLINE_TYPES = new Set(['text', 'strong', 'em', 'code', 'mark', 'link']);
const SAFE = /^(https?:|mailto:)/;

function checkInline(nodes) {
  for (const node of nodes) {
    assert.ok(INLINE_TYPES.has(node.type), `inline type ${node.type}`);
    if (node.type === 'link') assert.match(node.href, SAFE);
    if (node.children) checkInline(node.children);
  }
}

function checkBlocks(blocks) {
  for (const block of blocks) {
    assert.ok(BLOCK_TYPES.has(block.type), `block type ${block.type}`);
    if (block.type === 'heading') checkInline(block.children);
    if (block.type === 'paragraph') block.lines.forEach(checkInline);
    if (block.type === 'list') block.items.forEach(checkInline);
    if (block.type === 'quote') {
      block.paragraphs.forEach((lines) => lines.forEach(checkInline));
      if (block.source?.href) assert.match(block.source.href, SAFE);
    }
  }
}

test('property: 2,000 random and hostile notes never throw and stay safe', () => {
  const pieces = [
    '<', '>', '[', ']', '(', ')', '*', '**', '==', '`', '```', '\\', '!', '#', '-', '1.', '\n', ' ', '\t',
    'javascript:alert(1)', 'data:x', 'https://e.org/', 'onerror=', '<img src=x>', '<script>', '[[', '![',
    '> ', 'text', '🌊', '\u0000', '\u202e', 'mailto:a@b', '(', 'http://', '%28',
  ];
  let seed = 42;
  const random = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };
  for (let n = 0; n < 2000; n++) {
    let input = '';
    const length = Math.floor(random() * 40);
    for (let k = 0; k < length; k++) input += pieces[Math.floor(random() * pieces.length)];
    checkBlocks(parseNotes(input));
  }
});

test('very long lines are kept as plain text (no slow parsing)', () => {
  const long = 'a*'.repeat(25_000);
  const started = Date.now();
  const [para] = parseNotes(long);
  assert.ok(Date.now() - started < 500);
  assert.deepEqual(para.lines, [[text(long)]]);
});
