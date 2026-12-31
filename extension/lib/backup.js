// in-note backups (SPEC §6, D16, D17): what goes into a backup, strict validation of a backup
// you import (it may come from anyone), and the merge into what you already have. Pure.
import { COLORS, displayTitle, sortByEdited } from './notepads.js';
import { combinedMarkdown, notepadFilename, notepadMarkdown } from './export.js';
import { isoWithOffset, zonedParts } from './time.js';

export const BACKUP_FORMAT = 'in-note-backup';
export const BACKUP_VERSION = 1;
export const BACKUP_JSON = 'in-note.json';

export const BACKUP_LIMITS = Object.freeze({
  notepads: 10_000,
  title: 500,
  body: 5_000_000,
  pages: 50_000,
  highlightsPerPage: 5_000,
  exact: 10_000,
  context: 200,
  url: 4_096,
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export class BackupError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BackupError';
  }
}

// ---------------------------------------------------------------------------------------
// Building a backup.

/** "in-note backup 2026-12-21 1432.zip" */
export function backupFilename(now, timeZone) {
  const p = zonedParts(now, timeZone);
  return `in-note backup ${p.date} ${p.time.replace(':', '')}.zip`;
}

function uniquePath(path, taken) {
  if (!taken.has(path)) {
    taken.add(path);
    return path;
  }
  const base = path.replace(/\.md$/, '');
  for (let n = 2; ; n++) {
    const candidate = `${base} (${n}).md`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
}

/**
 * Files of a backup: in-note.json (everything, the file Import reads), in-note.md (all live
 * notepads in one file) and notepads/<name>.md (one per live notepad, for Obsidian and others).
 * `highlights` maps page key → highlight list.
 */
export function buildBackup({ notepads, highlights, now, timeZone, extensionVersion }) {
  const all = sortByEdited(notepads);
  const live = all.filter((notepad) => !notepad.deletedAt);
  const data = {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: isoWithOffset(now, timeZone),
    extensionVersion,
    // Without the text of a notepad you just emptied: the backup shows nothing you can't see.
    notepads: all.map(({ clearedBody, ...notepad }) => notepad),
    highlights,
  };
  const taken = new Set();
  return [
    { path: BACKUP_JSON, data: `${JSON.stringify(data, null, 2)}\n` },
    { path: 'in-note.md', data: combinedMarkdown(live, now, timeZone) },
    ...live.map((notepad) => ({
      path: uniquePath(`notepads/${notepadFilename(notepad)}`, taken),
      data: notepadMarkdown(notepad),
    })),
  ];
}

// ---------------------------------------------------------------------------------------
// Validating a backup to import: build fresh objects from known fields only, never spread
// what came in (plan risk R5); clamp future dates to now (R6).

function fail(path, message) {
  throw new BackupError(`Can't import this backup: ${path} ${message}.`);
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function ownKeys(value, path) {
  const keys = Object.keys(value);
  for (const key of keys) if (FORBIDDEN_KEYS.has(key)) fail(path, `has a forbidden key "${key}"`);
  return keys;
}

function string(value, path, max, { allowEmpty = true } = {}) {
  if (typeof value !== 'string') fail(path, 'should be text');
  if (!allowEmpty && value === '') fail(path, 'is empty');
  if ([...value].length > max) fail(path, `is longer than ${max.toLocaleString('en')} characters`);
  return value;
}

function optionalString(value, path, max) {
  return value === null || value === undefined ? null : string(value, path, max);
}

function time(value, path, now) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) fail(path, 'should be a date (milliseconds)');
  return Math.min(Math.floor(value), now);
}

function uuid(value, path) {
  if (typeof value !== 'string' || !UUID.test(value)) fail(path, 'should be an in-note id');
  return value.toLowerCase();
}

function timeZoneName(value, path) {
  string(value, path, 100, { allowEmpty: false });
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
  } catch {
    fail(path, `is not a known time zone ("${value}")`);
  }
  return value;
}

// Page and frame addresses are only ever compared, never opened or rendered as links, so any
// address that parses is accepted (frames can be about:srcdoc, blob:, …).
function address(value, path) {
  string(value, path, BACKUP_LIMITS.url, { allowEmpty: false });
  try {
    new URL(value);
  } catch {
    fail(path, 'should be an address');
  }
  return value;
}

function notepadFrom(raw, path, now) {
  if (!isPlainObject(raw)) fail(path, 'should be a notepad');
  ownKeys(raw, path);
  if (!COLORS.includes(raw.color)) fail(`${path}.color`, `should be one of ${COLORS.join(', ')}`);
  const notepad = {
    id: uuid(raw.id, `${path}.id`),
    userTitle: optionalString(raw.userTitle, `${path}.userTitle`, BACKUP_LIMITS.title),
    pageTitle: optionalString(raw.pageTitle, `${path}.pageTitle`, BACKUP_LIMITS.title),
    color: raw.color,
    createdAt: time(raw.createdAt, `${path}.createdAt`, now),
    createdTz: timeZoneName(raw.createdTz, `${path}.createdTz`),
    updatedAt: time(raw.updatedAt, `${path}.updatedAt`, now),
    body: string(raw.body, `${path}.body`, BACKUP_LIMITS.body),
  };
  if (raw.deletedAt !== undefined && raw.deletedAt !== null) notepad.deletedAt = time(raw.deletedAt, `${path}.deletedAt`, now);
  return notepad;
}

function highlightFrom(raw, path, now) {
  if (!isPlainObject(raw)) fail(path, 'should be a highlight');
  ownKeys(raw, path);
  const highlight = {
    id: uuid(raw.id, `${path}.id`),
    exact: string(raw.exact, `${path}.exact`, BACKUP_LIMITS.exact, { allowEmpty: false }),
    prefix: string(raw.prefix ?? '', `${path}.prefix`, BACKUP_LIMITS.context),
    suffix: string(raw.suffix ?? '', `${path}.suffix`, BACKUP_LIMITS.context),
    frameKey: raw.frameKey === null || raw.frameKey === undefined ? null : address(raw.frameKey, `${path}.frameKey`),
    url: address(raw.url, `${path}.url`),
    createdAt: time(raw.createdAt, `${path}.createdAt`, now),
  };
  if (raw.startHint !== undefined) {
    if (typeof raw.startHint !== 'number' || !Number.isInteger(raw.startHint) || raw.startHint < 0) {
      fail(`${path}.startHint`, 'should be a position');
    }
    highlight.startHint = raw.startHint;
  }
  return highlight;
}

/**
 * The backup's content, validated. Returns { notepads, highlights: Map(pageKey → list) }.
 * Throws BackupError with a readable message naming the first problem.
 */
export function parseBackup(value, now) {
  if (!isPlainObject(value) || value.format !== BACKUP_FORMAT) {
    throw new BackupError("Can't import this file: it isn't an in-note backup.");
  }
  ownKeys(value, 'the backup');
  if (!Number.isInteger(value.version) || value.version < 1) fail('version', 'is missing or invalid');
  if (value.version > BACKUP_VERSION) {
    throw new BackupError('This backup was made by a newer in-note. Update in-note, then import it again.');
  }
  if (!Array.isArray(value.notepads)) fail('notepads', 'should be a list');
  if (value.notepads.length > BACKUP_LIMITS.notepads) fail('notepads', `has more than ${BACKUP_LIMITS.notepads} entries`);
  const seen = new Set();
  const notepads = value.notepads.map((raw, index) => {
    const notepad = notepadFrom(raw, `notepads[${index}]`, now);
    if (seen.has(notepad.id)) fail(`notepads[${index}].id`, 'appears twice');
    seen.add(notepad.id);
    return notepad;
  });

  const highlights = new Map();
  const rawHighlights = value.highlights ?? {};
  if (!isPlainObject(rawHighlights)) fail('highlights', 'should be a map of pages');
  const pages = ownKeys(rawHighlights, 'highlights');
  if (pages.length > BACKUP_LIMITS.pages) fail('highlights', `has more than ${BACKUP_LIMITS.pages} pages`);
  for (const page of pages) {
    const path = `highlights["${page.slice(0, 80)}"]`;
    address(page, path);
    const list = rawHighlights[page];
    if (!Array.isArray(list)) fail(path, 'should be a list');
    if (list.length > BACKUP_LIMITS.highlightsPerPage) fail(path, `has more than ${BACKUP_LIMITS.highlightsPerPage} highlights`);
    highlights.set(page, list.map((raw, index) => highlightFrom(raw, `${path}[${index}]`, now)));
  }
  return { notepads, highlights };
}

// ---------------------------------------------------------------------------------------
// Merging (D17): nothing is lost. A notepad in both keeps the more recently edited copy under
// its id; the other copy gets a new id and goes to the Trash.

function sameContent(a, b) {
  return (
    a.updatedAt === b.updatedAt &&
    a.body === b.body &&
    a.userTitle === b.userTitle &&
    a.pageTitle === b.pageTitle &&
    a.color === b.color
  );
}

function stored(notepad, { rev = 0, deletedAt = notepad.deletedAt } = {}) {
  const record = {
    id: notepad.id,
    userTitle: notepad.userTitle,
    pageTitle: notepad.pageTitle,
    color: notepad.color,
    createdAt: notepad.createdAt,
    createdTz: notepad.createdTz,
    updatedAt: notepad.updatedAt,
    body: notepad.body,
    rev,
    writer: 'import',
  };
  if (deletedAt !== undefined && deletedAt !== null) record.deletedAt = deletedAt;
  return record;
}

/**
 * current: { notepads: [...], highlights: Map(pageKey → list) }; incoming: from parseBackup.
 * Returns { notepads: records to store, highlights: Map of changed pages → full list, summary }.
 */
export function mergeBackup(current, incoming, now, newId = () => crypto.randomUUID()) {
  const byId = new Map(current.notepads.map((notepad) => [notepad.id, notepad]));
  const writes = [];
  const summary = { added: 0, updated: 0, unchanged: 0, keptInTrash: 0, highlights: 0, replaced: [] };

  for (const theirs of incoming.notepads) {
    const ours = byId.get(theirs.id);
    if (!ours) {
      writes.push(stored(theirs));
      summary.added++;
      continue;
    }
    if (sameContent(ours, theirs)) {
      summary.unchanged++;
      continue;
    }
    const theirsWins = theirs.updatedAt > ours.updatedAt;
    const loser = theirsWins ? ours : theirs;
    writes.push(stored({ ...stored(loser), id: newId() }, { deletedAt: now }));
    summary.keptInTrash++;
    if (theirsWins) {
      writes.push(stored(theirs, { rev: (ours.rev ?? 0) + 1, deletedAt: ours.deletedAt }));
      summary.updated++;
      summary.replaced.push(displayTitle(ours));
    }
  }

  const highlights = new Map();
  for (const [page, list] of incoming.highlights) {
    const existing = current.highlights.get(page) ?? [];
    const known = new Set(existing.map((highlight) => highlight.id));
    const added = list.filter((highlight) => !known.has(highlight.id));
    if (added.length === 0) continue;
    highlights.set(page, [...existing, ...added]);
    summary.highlights += added.length;
  }
  return { notepads: writes, highlights, summary };
}

/** "3 added, 1 updated, 1 older copy kept in Trash, 12 highlights" */
export function describeImport(summary) {
  const parts = [];
  if (summary.added) parts.push(`${summary.added} added`);
  if (summary.updated) parts.push(`${summary.updated} updated`);
  if (summary.keptInTrash) parts.push(`${summary.keptInTrash} older ${summary.keptInTrash === 1 ? 'copy' : 'copies'} kept in Trash`);
  if (summary.highlights) parts.push(`${summary.highlights} highlight${summary.highlights === 1 ? '' : 's'}`);
  if (parts.length === 0) return 'Nothing new: everything in this backup is already here';
  return `Imported: ${parts.join(', ')}`;
}
