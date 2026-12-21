import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeFilename,
  notepadFilename,
  notepadMarkdown,
  combinedFilename,
  combinedMarkdown,
} from '../extension/lib/export.js';

const created = Date.UTC(2026, 11, 20, 13, 32); // 14:32 in Paris
const notepad = {
  id: 'a',
  userTitle: null,
  pageTitle: 'Sea level rise – Wikipedia',
  color: 'yellow',
  createdAt: created,
  createdTz: 'Europe/Paris',
  updatedAt: created,
  body: '> Sea levels rose. (https://en.wikipedia.org/wiki/Sea_level_rise)\n\nMy note.',
  rev: 2,
};

test('notepadMarkdown matches SPEC §6', () => {
  assert.equal(
    notepadMarkdown(notepad),
    [
      '---',
      'title: "Sea level rise – Wikipedia"',
      'created: 2026-12-20T14:32:00+01:00',
      'color: yellow',
      '---',
      '',
      '# Sea level rise – Wikipedia',
      '',
      '> Sea levels rose. (https://en.wikipedia.org/wiki/Sea_level_rise)',
      '',
      'My note.',
      '',
    ].join('\n'),
  );
});

test('notepadMarkdown of an empty notepad has front matter and heading only', () => {
  const md = notepadMarkdown({ ...notepad, body: '', pageTitle: null });
  assert.ok(md.endsWith('# Untitled\n'));
});

test('notepadMarkdown escapes quotes in the YAML title', () => {
  assert.match(notepadMarkdown({ ...notepad, userTitle: 'He said "hi" \\o/' }), /^title: "He said \\"hi\\" \\\\o\/"$/m);
});

test('notepadFilename: creation date and time without colons, cleaned title', () => {
  assert.equal(notepadFilename(notepad), '2026-12-20 1432 Sea level rise – Wikipedia.md');
  assert.equal(notepadFilename({ ...notepad, userTitle: 'a/b: c?' }), '2026-12-20 1432 ab c.md');
});

test('sanitizeFilename trims, cuts to 80 characters and keeps non-Latin text', () => {
  assert.equal(sanitizeFilename('  ..Notes. '), 'Notes');
  assert.equal(sanitizeFilename('***'), 'untitled');
  assert.equal(sanitizeFilename('x'.repeat(100)).length, 80);
  assert.equal(sanitizeFilename('海面上昇 🌊 notes'), '海面上昇 🌊 notes');
  assert.equal(sanitizeFilename('tab\there\nnewline'), 'tab here newline');
});

test('combinedFilename uses the export time', () => {
  assert.equal(combinedFilename(created, 'Europe/Paris'), 'in-note export 2026-12-20 1432.md');
});

test('combinedMarkdown: front matter, then one section per notepad with a divider', () => {
  const second = { ...notepad, id: 'b', userTitle: 'Second', color: 'pink', body: '' };
  const md = combinedMarkdown([notepad, second], created, 'Europe/Paris');
  assert.equal(
    md,
    [
      '---',
      'exported: 2026-12-20T14:32:00+01:00',
      'count: 2',
      '---',
      '',
      '## Sea level rise – Wikipedia',
      '',
      '*Created 2026-12-20 14:32 +01:00 · yellow*',
      '',
      '> Sea levels rose. (https://en.wikipedia.org/wiki/Sea_level_rise)',
      '',
      'My note.',
      '',
      '---',
      '',
      '## Second',
      '',
      '*Created 2026-12-20 14:32 +01:00 · pink*',
      '',
      '---',
      '',
    ].join('\n'),
  );
});
