// Notepad model and the merge rules that keep clips from being lost (SPEC §4, §4.5, §7).
import { clipSeparator } from './text.js';

export const COLORS = Object.freeze(['yellow', 'pink', 'blue', 'green', 'purple', 'orange']);
export const TRASH_DAYS = 30;
export const MAX_TITLE = 500;
const DAY_MS = 86_400_000;

/**
 * Titles come from page <title>s, which any page controls: trimmed and cut to MAX_TITLE
 * characters with "…". Empty becomes null.
 */
export function capTitle(title) {
  if (title === null || title === undefined) return null;
  const trimmed = String(title).replace(/\s+/g, ' ').trim();
  if (!trimmed) return null;
  const chars = [...trimmed];
  return chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 1).join('')}…` : trimmed;
}

/** A new, empty notepad. `pageTitle` is null when created from the panel (no page known). */
export function createNotepad({ id, now, timeZone, color, pageTitle = null }) {
  if (!COLORS.includes(color)) throw new RangeError(`createNotepad: unknown color "${color}"`);
  return {
    id,
    userTitle: null,
    pageTitle: capTitle(pageTitle),
    color,
    createdAt: now,
    createdTz: timeZone,
    updatedAt: now,
    body: '',
    rev: 0,
    writer: null,
  };
}

/** Title to show: typed title, else the source page's title, else "Untitled". */
export function displayTitle(notepad) {
  return notepad.userTitle || notepad.pageTitle || 'Untitled';
}

/** Discarded instead of kept when you switch away (SPEC §4.4 "no empty piles"). */
export function isEmptyNotepad(notepad) {
  return !notepad.userTitle && notepad.body.trim() === '';
}

/**
 * Stores new text in `notepad`. When a notepad without a typed title loses all its text, the
 * text it had is kept in `clearedBody`, because leaving it would otherwise discard the notepad
 * with no way back (SPEC §4.4). Any new text, or a typed title, drops it again.
 */
export function setBody(notepad, body) {
  if (body.trim() !== '' || notepad.userTitle) delete notepad.clearedBody;
  else if (notepad.body.trim() !== '') notepad.clearedBody = notepad.body;
  notepad.body = body;
}

/** Marks `notepad` as deleted. An emptied one goes to the Trash with the text it had. */
export function moveToTrash(notepad, now) {
  if (notepad.clearedBody) {
    notepad.body = notepad.clearedBody;
    notepad.rev += 1;
    notepad.writer = null;
    delete notepad.clearedBody;
  }
  notepad.deletedAt = now;
}

/** What "Delete forever" asks. Highlights are stored apart from notepads (D13), so it says so. */
export function purgeQuestion(notepad) {
  return (
    `Delete "${displayTitle(notepad)}" forever? This can't be undone.\n\n` +
    'Highlights you made on web pages are not deleted: in-note keeps their text and the page address until you remove them on that page.'
  );
}

export function nextColor(cursor) {
  return COLORS[(cursor + 1) % COLORS.length];
}

/** Body after appending a clip: exactly one blank line before it (SPEC §4.5). */
export function appendClip(body, markdown) {
  return body + clipSeparator(body) + markdown;
}

/**
 * Body to store when a panel saves `body`, typed on top of `baseBody` (storage revision
 * `baseRev`), while storage now holds `stored`. If clips were appended since, they are kept
 * after the typed text; any other concurrent change loses to this save (SPEC §4.5 v1 limit).
 */
export function mergeSave(stored, { baseRev, baseBody, body }) {
  if (stored.rev === baseRev || stored.body === baseBody) return body;
  if (!stored.body.startsWith(baseBody)) return body;
  const appended = stored.body.slice(baseBody.length).replace(/^\n+/, '');
  return appended ? appendClip(body, appended) : body;
}

/**
 * How a panel updates its editor when storage changes under it. `local` is the editor text,
 * `ref` the stored body it was derived from, `remote` the new stored body.
 * Returns { insert } to append at the end of the editor (keeps undo and caret),
 * { replace } to load wholesale, or {} to keep the editor as is.
 */
export function reconcile(local, ref, remote) {
  if (remote === local) return {};
  if (remote.startsWith(ref)) {
    const suffix = remote.slice(ref.length);
    if (!suffix) return {};
    if (local === ref) return { insert: suffix };
    return { insert: clipSeparator(local) + suffix.replace(/^\n+/, '') };
  }
  if (local === ref) return { replace: remote };
  return {};
}

/** Live notepads, most recently edited first. */
export function sortByEdited(notepads) {
  return [...notepads].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function isExpiredTrash(notepad, now) {
  return typeof notepad.deletedAt === 'number' && now - notepad.deletedAt > TRASH_DAYS * DAY_MS;
}
