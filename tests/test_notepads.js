import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COLORS,
  MAX_TITLE,
  capTitle,
  appendClip,
  createNotepad,
  displayTitle,
  isEmptyNotepad,
  isExpiredTrash,
  mergeSave,
  moveToTrash,
  nextColor,
  purgeQuestion,
  reconcile,
  setBody,
  sortByEdited,
} from '../extension/lib/notepads.js';

const base = { id: 'a', now: 1000, timeZone: 'Europe/Paris', color: 'yellow' };

test('createNotepad starts empty at revision 0', () => {
  const notepad = createNotepad({ ...base, pageTitle: 'Sea level rise' });
  assert.equal(notepad.body, '');
  assert.equal(notepad.rev, 0);
  assert.equal(notepad.pageTitle, 'Sea level rise');
  assert.equal(notepad.userTitle, null);
  assert.equal(notepad.createdTz, 'Europe/Paris');
});

test('createNotepad rejects unknown colors', () => {
  assert.throws(() => createNotepad({ ...base, color: 'red' }), RangeError);
});

test('displayTitle prefers the typed title, then the page title, then Untitled', () => {
  const notepad = createNotepad(base);
  assert.equal(displayTitle(notepad), 'Untitled');
  assert.equal(displayTitle({ ...notepad, pageTitle: 'Page' }), 'Page');
  assert.equal(displayTitle({ ...notepad, pageTitle: 'Page', userTitle: 'Mine' }), 'Mine');
});

test('isEmptyNotepad: no text and no typed title', () => {
  const notepad = createNotepad({ ...base, pageTitle: 'Page' });
  assert.equal(isEmptyNotepad(notepad), true);
  assert.equal(isEmptyNotepad({ ...notepad, body: '  \n' }), true);
  assert.equal(isEmptyNotepad({ ...notepad, body: 'x' }), false);
  assert.equal(isEmptyNotepad({ ...notepad, userTitle: 'Mine' }), false);
});

test('setBody: an emptied notepad remembers the text it had, until there is text again', () => {
  const notepad = createNotepad(base);
  setBody(notepad, '');
  assert.equal('clearedBody' in notepad, false, 'never had text');
  setBody(notepad, 'Two hours of research');
  setBody(notepad, ' \n');
  assert.equal(notepad.body, ' \n');
  assert.equal(notepad.clearedBody, 'Two hours of research');
  setBody(notepad, '');
  assert.equal(notepad.clearedBody, 'Two hours of research', 'a second empty save keeps it');
  setBody(notepad, 'New start');
  assert.equal('clearedBody' in notepad, false);
});

test('setBody: with a typed title nothing hidden is kept, because the notepad itself stays', () => {
  const notepad = { ...createNotepad(base), userTitle: 'Thesis', body: 'text' };
  setBody(notepad, '');
  assert.equal('clearedBody' in notepad, false);
});

test('moveToTrash: an emptied notepad gets its text back, others only the date', () => {
  const emptied = { ...createNotepad(base), body: 'text', rev: 3, writer: 'w' };
  setBody(emptied, '');
  moveToTrash(emptied, 5000);
  assert.equal(emptied.body, 'text');
  assert.equal(emptied.deletedAt, 5000);
  assert.equal(emptied.rev, 4);
  assert.equal('clearedBody' in emptied, false);
  const normal = { ...createNotepad(base), body: 'text', rev: 3 };
  moveToTrash(normal, 5000);
  assert.deepEqual([normal.body, normal.rev, normal.deletedAt], ['text', 3, 5000]);
});

test('purgeQuestion names the notepad and says that highlights stay', () => {
  const question = purgeQuestion({ ...createNotepad(base), userTitle: 'Mine' });
  assert.match(question, /^Delete "Mine" forever\? This can't be undone\./);
  assert.match(question, /Highlights .* are not deleted/);
});

test('nextColor cycles through the palette', () => {
  assert.equal(nextColor(-1), COLORS[0]);
  assert.equal(nextColor(0), COLORS[1]);
  assert.equal(nextColor(COLORS.length - 1), COLORS[0]);
});

test('appendClip leaves one blank line before the clip', () => {
  assert.equal(appendClip('', '> a'), '> a');
  assert.equal(appendClip('note', '> a'), 'note\n\n> a');
  assert.equal(appendClip('note\n', '> a'), 'note\n\n> a');
});

test('mergeSave: nothing changed since the base, the save wins', () => {
  assert.equal(mergeSave({ rev: 3, body: 'old' }, { baseRev: 3, baseBody: 'old', body: 'old typed' }), 'old typed');
});

test('mergeSave: a clip appended since the base is kept after the typed text', () => {
  const stored = { rev: 4, body: 'note\n\n> clip' };
  assert.equal(mergeSave(stored, { baseRev: 3, baseBody: 'note', body: 'note and more' }), 'note and more\n\n> clip');
});

test('mergeSave: an unrelated concurrent edit loses to this save (v1 limit)', () => {
  const stored = { rev: 4, body: 'rewritten elsewhere' };
  assert.equal(mergeSave(stored, { baseRev: 3, baseBody: 'note', body: 'note typed' }), 'note typed');
});

test('reconcile: a clip arriving while nothing is typed is appended as is', () => {
  assert.deepEqual(reconcile('note', 'note', 'note\n\n> clip'), { insert: '\n\n> clip' });
});

test('reconcile: a clip arriving while typing is appended after the typed text', () => {
  assert.deepEqual(reconcile('note typed', 'note', 'note\n\n> clip'), { insert: '\n\n> clip' });
  assert.deepEqual(reconcile('note typed\n', 'note', 'note\n\n> clip'), { insert: '\n> clip' });
});

test('reconcile: own save echoed back changes nothing', () => {
  assert.deepEqual(reconcile('note typed more', 'note typed', 'note typed'), {});
  assert.deepEqual(reconcile('same', 'old', 'same'), {});
});

test('reconcile: another window rewrote the text', () => {
  assert.deepEqual(reconcile('note', 'note', 'other'), { replace: 'other' });
  assert.deepEqual(reconcile('note typed', 'note', 'other'), {});
});

test('sortByEdited puts the most recently edited first', () => {
  const list = [{ id: 'a', updatedAt: 1 }, { id: 'b', updatedAt: 3 }, { id: 'c', updatedAt: 2 }];
  assert.deepEqual(sortByEdited(list).map((n) => n.id), ['b', 'c', 'a']);
});

test('isExpiredTrash after 30 days only', () => {
  const day = 86_400_000;
  assert.equal(isExpiredTrash({ deletedAt: 0 }, 30 * day), false);
  assert.equal(isExpiredTrash({ deletedAt: 0 }, 30 * day + 1), true);
  assert.equal(isExpiredTrash({}, 100 * day), false);
});

test('capTitle trims, collapses spaces and cuts page titles to 500 characters', () => {
  assert.equal(capTitle(null), null);
  assert.equal(capTitle('   '), null);
  assert.equal(capTitle('  Sea   level\nrise '), 'Sea level rise');
  const long = capTitle('x'.repeat(2000));
  assert.equal([...long].length, MAX_TITLE);
  assert.ok(long.endsWith('…'));
  assert.equal([...capTitle('🌊'.repeat(600))].length, MAX_TITLE);
});

test('createNotepad caps the page title', () => {
  assert.equal([...createNotepad({ ...base, pageTitle: 'y'.repeat(900) }).pageTitle].length, MAX_TITLE);
});
