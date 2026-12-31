import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKUP_FORMAT,
  BACKUP_JSON,
  BackupError,
  backupFilename,
  buildBackup,
  describeImport,
  mergeBackup,
  parseBackup,
} from '../extension/lib/backup.js';

const NOW = Date.UTC(2026, 11, 21, 14, 32);
const TZ = 'Europe/Paris';
const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const HL1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HL2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function notepad(overrides = {}) {
  return {
    id: ID1,
    userTitle: null,
    pageTitle: 'Sea level rise',
    color: 'yellow',
    createdAt: NOW - 3_600_000,
    createdTz: TZ,
    updatedAt: NOW - 60_000,
    body: '> Quote (https://e.org/a)',
    rev: 4,
    writer: 'w1',
    ...overrides,
  };
}

function highlight(overrides = {}) {
  return { id: HL1, exact: 'Quote', prefix: 'A ', suffix: ' B', startHint: 2, frameKey: null, url: 'https://e.org/a', createdAt: NOW - 1000, ...overrides };
}

function backupOf(notepads, highlights = {}) {
  return { format: BACKUP_FORMAT, version: 1, exportedAt: '2026-12-21T15:32:00+01:00', extensionVersion: '1.0.0', notepads, highlights };
}

test('backupFilename uses local date and time', () => {
  assert.equal(backupFilename(NOW, TZ), 'in-note backup 2026-12-21 1532.zip');
});

test('buildBackup leaves out the text of a notepad that was just emptied', () => {
  const emptied = notepad({ body: '', clearedBody: 'removed text' });
  const files = buildBackup({ notepads: [emptied], highlights: {}, now: NOW, timeZone: TZ, extensionVersion: '1.0.1' });
  assert.equal(files.some((file) => file.data.includes('removed text')), false);
});

test('buildBackup: JSON with everything, combined file, one .md per live notepad', () => {
  const live = notepad();
  const twin = notepad({ id: ID2, updatedAt: NOW - 120_000 });
  const trashed = notepad({ id: '33333333-3333-4333-8333-333333333333', deletedAt: NOW - 1000 });
  const files = buildBackup({
    notepads: [trashed, twin, live],
    highlights: { 'https://e.org/a': [highlight()] },
    now: NOW,
    timeZone: TZ,
    extensionVersion: '1.1.0',
  });
  const paths = files.map((f) => f.path);
  assert.equal(paths[0], BACKUP_JSON);
  assert.equal(paths[1], 'in-note.md');
  assert.deepEqual(paths.slice(2), ['notepads/2026-12-21 1432 Sea level rise.md', 'notepads/2026-12-21 1432 Sea level rise (2).md']);
  const data = JSON.parse(files[0].data);
  assert.equal(data.format, BACKUP_FORMAT);
  assert.equal(data.extensionVersion, '1.1.0');
  assert.equal(data.notepads.length, 3, 'Trash included');
  assert.deepEqual(Object.keys(data.highlights), ['https://e.org/a']);
  assert.ok(!files[1].data.includes(trashed.id));
});

test('a backup parses back to the same notepads and highlights', () => {
  const files = buildBackup({ notepads: [notepad()], highlights: { 'https://e.org/a': [highlight()] }, now: NOW, timeZone: TZ, extensionVersion: '1.1.0' });
  const parsed = parseBackup(JSON.parse(files[0].data), NOW);
  const { rev, writer, ...expected } = notepad();
  assert.deepEqual(parsed.notepads, [expected]);
  assert.deepEqual(parsed.highlights.get('https://e.org/a'), [highlight()]);
});

test('parseBackup refuses files that are not in-note backups, or are from a newer version', () => {
  assert.throws(() => parseBackup([], NOW), /isn't an in-note backup/);
  assert.throws(() => parseBackup({ format: 'other' }, NOW), /isn't an in-note backup/);
  assert.throws(() => parseBackup({ ...backupOf([]), version: 2 }, NOW), /newer in-note/);
  assert.throws(() => parseBackup({ ...backupOf([]), version: 'x' }, NOW), BackupError);
});

test('prototype pollution keys are refused anywhere', () => {
  const polluted = JSON.parse(`{"format":"${BACKUP_FORMAT}","version":1,"notepads":[],"highlights":{"__proto__":[]}}`);
  assert.throws(() => parseBackup(polluted, NOW), /forbidden key "__proto__"/);
  const inNotepad = backupOf([{ ...notepad(), constructor: 'x' }]);
  assert.throws(() => parseBackup(inNotepad, NOW), /forbidden key "constructor"/);
  assert.equal({}.polluted, undefined);
});

test('unknown fields are dropped, never copied', () => {
  const parsed = parseBackup(backupOf([{ ...notepad(), evil: '<script>', rev: 999 }]), NOW);
  assert.ok(!('evil' in parsed.notepads[0]));
  assert.ok(!('rev' in parsed.notepads[0]));
});

test('invalid values are refused with the path of the problem', () => {
  const cases = [
    [{ createdTz: 'Mars/Olympus' }, /createdTz is not a known time zone/],
    [{ color: 'red' }, /color should be one of/],
    [{ id: '../../etc' }, /id should be an in-note id/],
    [{ body: 42 }, /body should be text/],
    [{ updatedAt: 'tomorrow' }, /updatedAt should be a date/],
    [{ pageTitle: 'x'.repeat(501) }, /pageTitle is longer than 500/],
  ];
  for (const [override, message] of cases) {
    assert.throws(() => parseBackup(backupOf([notepad(override)]), NOW), message, JSON.stringify(override).slice(0, 40));
  }
  assert.throws(() => parseBackup(backupOf([notepad(), notepad()]), NOW), /appears twice/);
  assert.throws(() => parseBackup(backupOf([], { 'not a url': [] }), NOW), /should be an address/);
  assert.throws(() => parseBackup(backupOf([], { 'https://e.org/': [highlight({ exact: '' })] }), NOW), /exact is empty/);
  assert.throws(() => parseBackup(backupOf([], { 'https://e.org/': [highlight({ startHint: -1 })] }), NOW), /startHint/);
});

test('frames with about:srcdoc addresses are accepted', () => {
  const parsed = parseBackup(backupOf([], { 'https://e.org/': [highlight({ frameKey: 'about:srcdoc' })] }), NOW);
  assert.equal(parsed.highlights.get('https://e.org/')[0].frameKey, 'about:srcdoc');
});

test('future dates are clamped to the import time (no permanent merge win)', () => {
  const year3000 = Date.UTC(3000, 0, 1);
  const [parsed] = parseBackup(backupOf([notepad({ updatedAt: year3000, createdAt: year3000, deletedAt: year3000 })]), NOW).notepads;
  assert.equal(parsed.updatedAt, NOW);
  assert.equal(parsed.createdAt, NOW);
  assert.equal(parsed.deletedAt, NOW);
});

const ids = (() => {
  let n = 0;
  return () => `99999999-9999-4999-8999-${String(++n).padStart(12, '0')}`;
})();

test('merge: new notepads are added, identical ones skipped', () => {
  const ours = notepad();
  const { rev, writer, ...same } = ours;
  const fresh = { ...same, id: ID2 };
  const result = mergeBackup({ notepads: [ours], highlights: new Map() }, { notepads: [same, fresh], highlights: new Map() }, NOW, ids);
  assert.deepEqual(result.notepads.map((n) => n.id), [ID2]);
  assert.equal(result.notepads[0].rev, 0);
  assert.deepEqual(result.summary, { added: 1, updated: 0, unchanged: 1, keptInTrash: 0, highlights: 0, replaced: [] });
});

test('merge: a newer incoming copy replaces ours; ours goes to Trash under a new id', () => {
  const ours = notepad({ body: 'mine', updatedAt: NOW - 60_000 });
  const theirs = parseBackup(backupOf([notepad({ body: 'theirs', updatedAt: NOW - 1000 })]), NOW).notepads[0];
  const result = mergeBackup({ notepads: [ours], highlights: new Map() }, { notepads: [theirs], highlights: new Map() }, NOW, ids);
  const [kept, replaced] = result.notepads;
  assert.equal(kept.body, 'mine');
  assert.notEqual(kept.id, ID1);
  assert.equal(kept.deletedAt, NOW);
  assert.equal(replaced.id, ID1);
  assert.equal(replaced.body, 'theirs');
  assert.equal(replaced.rev, ours.rev + 1, 'open panels see a newer revision');
  assert.equal(result.summary.updated, 1);
  assert.deepEqual(result.summary.replaced, ['Sea level rise']);
});

test('merge: an older incoming copy goes to Trash; ours is untouched', () => {
  const ours = notepad({ body: 'mine', updatedAt: NOW - 1000 });
  const theirs = parseBackup(backupOf([notepad({ body: 'old', updatedAt: NOW - 60_000 })]), NOW).notepads[0];
  const result = mergeBackup({ notepads: [ours], highlights: new Map() }, { notepads: [theirs], highlights: new Map() }, NOW, ids);
  assert.equal(result.notepads.length, 1);
  assert.equal(result.notepads[0].body, 'old');
  assert.equal(result.notepads[0].deletedAt, NOW);
  assert.notEqual(result.notepads[0].id, ID1);
  assert.equal(result.summary.updated, 0);
});

test('merge: highlights are combined per page by id', () => {
  const current = new Map([['https://e.org/a', [highlight()]]]);
  const incoming = new Map([
    ['https://e.org/a', [highlight(), highlight({ id: HL2, exact: 'Other' })]],
    ['https://e.org/b', [highlight()]],
  ]);
  const result = mergeBackup({ notepads: [], highlights: current }, { notepads: [], highlights: incoming }, NOW, ids);
  assert.deepEqual(result.highlights.get('https://e.org/a').map((h) => h.id), [HL1, HL2]);
  assert.deepEqual(result.highlights.get('https://e.org/b').map((h) => h.id), [HL1]);
  assert.equal(result.summary.highlights, 2);
});

test('describeImport summarises what happened', () => {
  assert.equal(describeImport({ added: 0, updated: 0, keptInTrash: 0, highlights: 0 }), 'Nothing new: everything in this backup is already here');
  assert.equal(
    describeImport({ added: 3, updated: 1, keptInTrash: 1, highlights: 12 }),
    'Imported: 3 added, 1 updated, 1 older copy kept in Trash, 12 highlights',
  );
});
