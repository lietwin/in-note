// Side panel: the active sticky, the notepad list and the Trash (SPEC §3, §4, §6).
// All writes go through the background worker (single writer); this page reads storage and
// keeps the editor in step with it without losing typed text or clips (SPEC §4.5).
import { COLORS, displayTitle, purgeQuestion, reconcile, sortByEdited, appendClip } from './lib/notepads.js';
import { clipSeparator } from './lib/text.js';
import { formatFullTime, formatHeaderTime, systemTimeZone } from './lib/time.js';
import { notepadFilename, notepadMarkdown } from './lib/export.js';
import { BACKUP_JSON, BackupError, backupFilename, buildBackup, describeImport } from './lib/backup.js';
import { unzip, zipFiles } from './lib/zip.js';
import { parseNotes } from './lib/render.js';

const SAVE_DELAY_MS = 400;
const UNDO_MS = 10_000;
const NOTICE_MS = 4_000;

const $ = (id) => document.getElementById(id);
const el = {
  noteView: $('note-view'),
  listView: $('list-view'),
  trashView: $('trash-view'),
  title: $('title'),
  time: $('time'),
  notepad: $('notepad'),
  empty: $('empty'),
  swatches: $('swatches'),
  colorButton: $('btn-color'),
  cards: $('cards'),
  trashItems: $('trash-items'),
  trashButton: $('btn-trash'),
  snackbar: $('snackbar'),
  snackText: $('snack-text'),
  notice: $('notice'),
  reader: $('reader'),
  readButton: $('btn-read'),
  editButton: $('btn-edit'),
};

const notepads = new Map();
let activeId = null;
let view = 'note';

// The editor's relation to storage: `baseBody` (revision `baseRev`) is the stored text the
// editor was derived from; `inflight` maps a pending save's id to the body it sent.
const sync = { id: null, baseRev: 0, baseBody: '', inflight: new Map() };
let saveTimer = null;
let saving = Promise.resolve();

// ---------------------------------------------------------------------------------------
// Talking to the worker.

async function op(name, args = {}) {
  const response = await chrome.runtime.sendMessage({ op: name, ...args });
  if (!response) throw new Error(`no answer from in-note for "${name}"`);
  if (!response.ok) throw new Error(response.error);
  return response.result;
}

function guard(task) {
  return async (...args) => {
    try {
      await task(...args);
    } catch (error) {
      console.error('in-note panel:', error);
      showNotice(error.message, 'error');
    }
  };
}

// ---------------------------------------------------------------------------------------
// Editor sync.

/** Appends text at the end through the editing pipeline, so Cmd+Z undoes it and the caret stays. */
export function insertAtEnd(textarea, text) {
  if (viewMode === 'read') {
    // The editor is hidden and can't take focus: append directly (nothing to undo in Read mode)
    // rather than letting insertText land in whatever element has focus.
    textarea.value += text;
    return true;
  }
  const hadFocus = document.activeElement === textarea;
  const { selectionStart, selectionEnd, scrollTop } = textarea;
  const atBottom = textarea.scrollTop + textarea.clientHeight >= textarea.scrollHeight - 4;
  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  const viaEditing = document.execCommand('insertText', false, text);
  if (!viaEditing) {
    textarea.value += text;
    console.error('in-note panel: insertText refused; text appended without undo history');
  }
  textarea.setSelectionRange(selectionStart, selectionEnd);
  textarea.scrollTop = atBottom ? textarea.scrollHeight : scrollTop;
  if (!hadFocus) textarea.blur();
  return viaEditing;
}

/** A clip appended the way the worker does it (kept for the Chrome harness). */
export function insertClip(textarea, markdown) {
  return insertAtEnd(textarea, clipSeparator(textarea.value) + markdown);
}

function loadEditor(notepad) {
  clearTimeout(saveTimer);
  el.notepad.value = notepad.body;
  Object.assign(sync, { id: notepad.id, baseRev: notepad.rev, baseBody: notepad.body, inflight: new Map() });
  scheduleRender();
}

function applyRemote(notepad) {
  if (notepad.id !== sync.id || notepad.rev <= sync.baseRev) return;
  const ref = sync.inflight.get(notepad.writer) ?? sync.baseBody;
  const ownSave = sync.inflight.delete(notepad.writer);
  const change = reconcile(el.notepad.value, ref, notepad.body);
  if (change.insert) {
    insertAtEnd(el.notepad, change.insert);
    if (!ownSave && notepad.body.startsWith(ref)) {
      // Saves still on their way will get this clip merged in by the worker: expect that.
      const added = notepad.body.slice(ref.length).replace(/^\n+/, '');
      for (const [writeId, body] of sync.inflight) sync.inflight.set(writeId, appendClip(body, added));
    }
  } else if (change.replace !== undefined) {
    el.notepad.value = change.replace;
  }
  sync.baseRev = notepad.rev;
  sync.baseBody = notepad.body;
  if (el.notepad.value !== sync.baseBody) scheduleSave();
  scheduleRender();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY_MS);
}

/**
 * Saves now (queued behind any save in flight). Resolves once stored. The editor's state is
 * captured here, so a save requested just before switching notepads still saves the old one.
 */
function save() {
  clearTimeout(saveTimer);
  const snapshot = { id: sync.id, body: el.notepad.value, baseRev: sync.baseRev, baseBody: sync.baseBody };
  saving = saving.catch(() => {}).then(() => saveNow(snapshot));
  return saving;
}

async function saveNow(snapshot) {
  // Still on the same notepad: send the freshest text and base instead of the snapshot.
  const current = snapshot.id === sync.id;
  const { id, body, baseRev, baseBody } = current
    ? { id: sync.id, body: el.notepad.value, baseRev: sync.baseRev, baseBody: sync.baseBody }
    : snapshot;
  if (!id || body === baseBody) return;
  const writeId = crypto.randomUUID();
  if (current) sync.inflight.set(writeId, body);
  try {
    const stored = await op('save', { id, baseRev, baseBody, body, writeId });
    applyRemote({ id, rev: stored.rev, body: stored.body, writer: writeId });
  } catch (error) {
    sync.inflight.delete(writeId);
    showNotice(`Not saved: ${error.message}`, 'error');
    throw error;
  }
}

// ---------------------------------------------------------------------------------------
// Rendering.

function liveNotepads() {
  return sortByEdited([...notepads.values()].filter((n) => !n.deletedAt));
}

function trashedNotepads() {
  return [...notepads.values()].filter((n) => n.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);
}

function firstLine(body) {
  const line = body.split('\n').find((l) => l.trim() && l.trim() !== '>') ?? '';
  return line.replace(/^>\s?/, '').replace(/==/g, '').trim() || 'Empty';
}

function renderHeader() {
  const active = notepads.get(activeId);
  const hasActive = Boolean(active && !active.deletedAt);
  el.notepad.hidden = !hasActive || viewMode === 'read';
  el.reader.hidden = !hasActive || viewMode !== 'read';
  el.empty.hidden = hasActive;
  el.readButton.setAttribute('aria-pressed', String(viewMode === 'read'));
  el.editButton.setAttribute('aria-pressed', String(viewMode === 'edit'));
  el.noteView.querySelector('.actions').hidden = !hasActive;
  el.title.disabled = !hasActive;
  if (!hasActive) {
    el.title.value = '';
    el.time.textContent = '';
    el.swatches.hidden = true;
    return;
  }
  el.noteView.dataset.color = active.color;
  if (document.activeElement !== el.title) el.title.value = displayTitle(active) === 'Untitled' ? '' : displayTitle(active);
  el.title.title = displayTitle(active);
  el.time.textContent = formatHeaderTime(active.createdAt, Date.now());
  el.time.title = formatFullTime(active.createdAt);
  el.time.dateTime = new Date(active.createdAt).toISOString();
  for (const swatch of el.swatches.children) swatch.setAttribute('aria-pressed', String(swatch.dataset.color === active.color));
}

function card(notepad) {
  const button = document.createElement('button');
  button.className = `card${notepad.id === activeId ? ' active' : ''}`;
  button.dataset.color = notepad.color;
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = displayTitle(notepad);
  const meta = document.createElement('span');
  meta.className = 'card-meta';
  meta.textContent = formatHeaderTime(notepad.createdAt, Date.now());
  meta.title = formatFullTime(notepad.createdAt);
  const first = document.createElement('span');
  first.className = 'card-first';
  first.textContent = firstLine(notepad.id === sync.id ? el.notepad.value : notepad.body);
  button.append(title, meta, first);
  button.addEventListener('click', guard(() => openNotepad(notepad.id)));
  const li = document.createElement('li');
  li.append(button);
  return li;
}

function trashItem(notepad) {
  const li = document.createElement('li');
  li.className = 'trash-item';
  li.dataset.color = notepad.color;
  const title = document.createElement('span');
  title.className = 'card-title';
  title.textContent = displayTitle(notepad);
  const meta = document.createElement('span');
  meta.className = 'card-meta';
  meta.textContent = `Deleted ${formatHeaderTime(notepad.deletedAt, Date.now())}`;
  const row = document.createElement('div');
  row.className = 'row';
  const restore = document.createElement('button');
  restore.textContent = 'Restore';
  restore.addEventListener('click', guard(() => op('restore', { id: notepad.id })));
  const purge = document.createElement('button');
  purge.textContent = 'Delete forever';
  purge.addEventListener(
    'click',
    guard(async () => {
      if (confirm(purgeQuestion(notepad))) await op('purge', { id: notepad.id });
    }),
  );
  row.append(restore, purge);
  li.append(title, meta, row);
  return li;
}

function emptyItem(text) {
  const li = document.createElement('li');
  li.className = 'empty-list';
  li.textContent = text;
  return li;
}

function renderLists() {
  const live = liveNotepads();
  el.cards.replaceChildren(...(live.length ? live.map(card) : [emptyItem('No notepads yet.')]));
  const trashed = trashedNotepads();
  el.trashButton.textContent = trashed.length ? `Trash (${trashed.length})` : 'Trash';
  el.trashItems.replaceChildren(...(trashed.length ? trashed.map(trashItem) : [emptyItem('Trash is empty.')]));
}

function render() {
  el.noteView.hidden = view !== 'note';
  el.listView.hidden = view !== 'list';
  el.trashView.hidden = view !== 'trash';
  renderHeader();
  renderLists();
}

function setView(next) {
  view = next;
  render();
}

let noticeTimer = null;
function showNotice(text, level = 'ok') {
  el.notice.textContent = text;
  el.notice.className = `notice ${level}`;
  el.notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    el.notice.hidden = true;
  }, NOTICE_MS);
}

let undoTimer = null;
function showUndo(text, undo) {
  el.snackText.textContent = text;
  el.snackbar.hidden = false;
  clearTimeout(undoTimer);
  const hide = () => {
    el.snackbar.hidden = true;
    el.snackbar.onclick = null;
  };
  undoTimer = setTimeout(hide, UNDO_MS);
  $('snack-undo').onclick = guard(async () => {
    clearTimeout(undoTimer);
    hide();
    await undo();
  });
}

// ---------------------------------------------------------------------------------------
// Read view (SPEC D15). Elements are built from the parsed tree with textContent only:
// never innerHTML, so text that came from a page can't become markup (risk R1).

const VIEW_MODE_KEY = 'in-note:view-mode';
const RENDER_DELAY_MS = 100;
let viewMode = localStorage.getItem(VIEW_MODE_KEY) === 'read' ? 'read' : 'edit';
let renderTimer = null;

function inlineNodes(nodes) {
  return nodes.map((node) => {
    if (node.type === 'text') return document.createTextNode(node.text);
    if (node.type === 'code') {
      const code = document.createElement('code');
      code.textContent = node.text;
      return code;
    }
    if (node.type === 'link') {
      const a = document.createElement('a');
      a.href = node.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = node.href;
      a.append(...inlineNodes(node.children));
      return a;
    }
    const tag = { strong: 'strong', em: 'em', mark: 'mark' }[node.type];
    if (!tag) throw new Error(`Read view: unknown inline node "${node.type}"`);
    const element = document.createElement(tag);
    element.append(...inlineNodes(node.children));
    return element;
  });
}

function linesElement(tag, lines) {
  const element = document.createElement(tag);
  lines.forEach((line, index) => {
    if (index > 0) element.append(document.createElement('br'));
    element.append(...inlineNodes(line));
  });
  return element;
}

function blockElement(block) {
  switch (block.type) {
    case 'heading': {
      const heading = document.createElement(`h${block.level}`);
      heading.append(...inlineNodes(block.children));
      return heading;
    }
    case 'paragraph':
      return linesElement('p', block.lines);
    case 'quote': {
      const figure = document.createElement('figure');
      figure.className = 'clip';
      const quote = document.createElement('blockquote');
      quote.append(...block.paragraphs.map((lines) => linesElement('p', lines)));
      figure.append(quote);
      if (block.source) {
        const caption = document.createElement('figcaption');
        caption.append('— ');
        if (block.source.href) {
          const a = document.createElement('a');
          a.href = block.source.href;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.title = block.source.href;
          a.textContent = `${block.source.label} ↗`;
          caption.append(a);
        } else {
          caption.append(block.source.label);
        }
        figure.append(caption);
      }
      return figure;
    }
    case 'list': {
      const list = document.createElement(block.ordered ? 'ol' : 'ul');
      if (block.ordered && block.start !== 1) list.start = block.start;
      list.append(
        ...block.items.map((item) => {
          const li = document.createElement('li');
          li.append(...inlineNodes(item));
          return li;
        }),
      );
      return list;
    }
    case 'code': {
      const pre = document.createElement('pre');
      const code = document.createElement('code');
      code.textContent = block.text;
      pre.append(code);
      return pre;
    }
    case 'rule':
      return document.createElement('hr');
    default:
      throw new Error(`Read view: unknown block "${block.type}"`);
  }
}

function renderReader() {
  clearTimeout(renderTimer);
  if (viewMode !== 'read') return;
  const blocks = parseNotes(el.notepad.value);
  if (blocks.length === 0) {
    const hint = document.createElement('p');
    hint.className = 'reader-empty';
    hint.textContent = 'Nothing here yet. Clip from a page, or switch to Edit to write.';
    el.reader.replaceChildren(hint);
    return;
  }
  el.reader.replaceChildren(...blocks.map(blockElement));
}

function scheduleRender() {
  if (viewMode !== 'read') return;
  clearTimeout(renderTimer);
  renderTimer = setTimeout(guard(renderReader), RENDER_DELAY_MS);
}

function setViewMode(mode) {
  viewMode = mode;
  localStorage.setItem(VIEW_MODE_KEY, mode);
  renderHeader();
  if (mode === 'read') renderReader();
  else el.notepad.focus();
}

// ---------------------------------------------------------------------------------------
// Actions.

function switchActive(id) {
  activeId = id;
  const active = notepads.get(id);
  if (active && !active.deletedAt) {
    if (sync.id !== id) loadEditor(active);
  } else {
    Object.assign(sync, { id: null, baseRev: 0, baseBody: '', inflight: new Map() });
    el.notepad.value = '';
  }
  render();
  scheduleRender();
}

/** Leaving a notepad you emptied moves it to the Trash (SPEC §4.4): say so and offer Undo. */
async function offerUndoIfTrashed(id) {
  if (!id) return;
  const { [`np:${id}`]: left } = await chrome.storage.local.get(`np:${id}`);
  if (left?.deletedAt) showUndo(`"${displayTitle(left)}" moved to Trash`, () => op('restore', { id, activate: true }));
}

async function openNotepad(id) {
  await save();
  const left = activeId;
  await op('activate', { id });
  if (left !== id) await offerUndoIfTrashed(left);
  setView('note');
}

async function newNotepad() {
  await save();
  const left = activeId;
  await op('newNotepad');
  await offerUndoIfTrashed(left);
  setView('note');
  el.notepad.focus();
}

function download(filename, content, type = 'text/markdown;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function withLocalBody(notepad) {
  return notepad.id === sync.id ? { ...notepad, body: el.notepad.value } : notepad;
}

async function exportActive() {
  await save();
  const active = withLocalBody(notepads.get(activeId));
  download(notepadFilename(active), notepadMarkdown(active));
}

// Backup and import (SPEC §6). The backup is built here from what the panel can read; the
// import is only parsed here and sent to the worker, which validates it again and writes.

async function backupZip() {
  await save();
  const all = [...notepads.values()].map(withLocalBody);
  if (all.length === 0) return null;
  const everything = await chrome.storage.local.get(null);
  const highlights = {};
  for (const [key, value] of Object.entries(everything)) if (key.startsWith('hl:')) highlights[key.slice(3)] = value;
  const now = Date.now();
  const timeZone = systemTimeZone();
  const files = buildBackup({ notepads: all, highlights, now, timeZone, extensionVersion: chrome.runtime.getManifest().version });
  return { filename: backupFilename(now, timeZone), bytes: zipFiles(files, { modified: new Date(now) }), count: all.length };
}

async function backupAll() {
  const backup = await backupZip();
  if (!backup) return showNotice('Nothing to back up yet', 'warn');
  download(backup.filename, backup.bytes, 'application/zip');
  showNotice(`Backed up ${backup.count} notepad${backup.count === 1 ? '' : 's'}`);
}

const MAX_IMPORT_BYTES = 50 * 1024 * 1024;

async function readBackupFile(file) {
  if (file.size > MAX_IMPORT_BYTES) throw new BackupError("Can't import this file: it is larger than 50 MB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let json;
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const [entry] = await unzip(bytes, { only: (path) => path === BACKUP_JSON || path.endsWith(`/${BACKUP_JSON}`) });
    if (!entry) throw new BackupError(`Can't import this file: the zip has no ${BACKUP_JSON}.`);
    json = new TextDecoder('utf-8', { fatal: true }).decode(entry.data);
  } else {
    json = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  }
  try {
    return JSON.parse(json);
  } catch {
    throw new BackupError(`Can't import this file: ${BACKUP_JSON} is not valid JSON.`);
  }
}

async function importFile(file) {
  // Typing during the import could overwrite a notepad the import updates: pause the editor.
  el.notepad.readOnly = true;
  try {
    await save();
    const backup = await readBackupFile(file);
    const summary = await op('importBackup', { backup });
    showNotice(describeImport(summary));
    return summary;
  } catch (error) {
    showNotice(error.message, 'warn');
    throw error;
  } finally {
    el.notepad.readOnly = false;
  }
}

async function trashActive() {
  await save();
  const id = activeId;
  const title = displayTitle(notepads.get(id));
  await op('trash', { id });
  showUndo(`"${title}" moved to Trash`, () => op('restore', { id, activate: true }));
}

async function commitTitle() {
  const active = notepads.get(activeId);
  if (!active) return;
  const typed = el.title.value.trim();
  const shown = displayTitle(active) === 'Untitled' ? '' : displayTitle(active);
  if (typed === shown) return;
  await op('setTitle', { id: active.id, title: typed });
}

// ---------------------------------------------------------------------------------------
// Wiring.

function buildSwatches() {
  for (const color of COLORS) {
    const swatch = document.createElement('button');
    swatch.className = 'swatch';
    swatch.dataset.color = color;
    swatch.title = color[0].toUpperCase() + color.slice(1);
    swatch.setAttribute('aria-label', swatch.title);
    swatch.addEventListener(
      'click',
      guard(async () => {
        await op('setColor', { id: activeId, color });
        el.swatches.hidden = true;
        el.colorButton.setAttribute('aria-expanded', 'false');
      }),
    );
    el.swatches.append(swatch);
  }
}

function wire() {
  el.notepad.addEventListener('input', scheduleSave);
  el.readButton.addEventListener('click', guard(async () => {
    await save();
    setViewMode('read');
  }));
  el.editButton.addEventListener('click', () => setViewMode('edit'));
  el.reader.addEventListener('dblclick', (event) => {
    if (!event.target.closest('a')) setViewMode('edit');
  });
  $('btn-list').addEventListener('click', guard(async () => {
    await save();
    setView('list');
  }));
  $('btn-new').addEventListener('click', guard(newNotepad));
  $('btn-new-list').addEventListener('click', guard(newNotepad));
  $('btn-new-empty').addEventListener('click', guard(newNotepad));
  $('btn-export').addEventListener('click', guard(exportActive));
  $('btn-backup').addEventListener('click', guard(backupAll));
  $('btn-import').addEventListener('click', () => $('import-file').click());
  $('import-file').addEventListener('change', (event) => {
    const [file] = event.target.files;
    event.target.value = '';
    if (file) importFile(file).catch((error) => console.error('in-note: import failed', error));
  });
  $('btn-delete').addEventListener('click', guard(trashActive));
  $('btn-back-list').addEventListener('click', () => setView('note'));
  $('btn-trash').addEventListener('click', () => setView('trash'));
  $('btn-back-trash').addEventListener('click', () => setView('list'));
  el.colorButton.addEventListener('click', () => {
    el.swatches.hidden = !el.swatches.hidden;
    el.colorButton.setAttribute('aria-expanded', String(!el.swatches.hidden));
  });

  let cancelTitle = false;
  el.title.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') el.title.blur();
    if (event.key === 'Escape') {
      cancelTitle = true;
      el.title.blur();
    }
  });
  el.title.addEventListener('blur', guard(async () => {
    if (cancelTitle) {
      cancelTitle = false;
      renderHeader();
      return;
    }
    await commitTitle();
    el.title.scrollLeft = 0;
  }));

  // Save right away when the panel is hidden or closed (SPEC §4.5).
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) save().catch(() => {});
    else renderHeader();
  });
  window.addEventListener('pagehide', () => save().catch(() => {}));
  // "Today" moves at midnight: re-evaluate times when the panel regains focus (SPEC §4.2).
  window.addEventListener('focus', () => render());

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    let changed = false;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key.startsWith('np:')) {
        const id = key.slice(3);
        if (newValue) notepads.set(id, newValue);
        else notepads.delete(id);
        if (newValue && !newValue.deletedAt && id === sync.id) applyRemote(newValue);
        changed = true;
      } else if (key === 'state') {
        const next = newValue?.activeId ?? null;
        if (next !== activeId) {
          // Another window or the worker switched notepads: keep what was typed here first.
          save().catch(() => {});
          activeId = next;
        }
        changed = true;
      }
    }
    if (!changed) return;
    if (sync.id !== activeId || !notepads.get(activeId) || notepads.get(activeId).deletedAt) switchActive(activeId);
    else render();
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === 'notice') showNotice(message.text, message.level);
    return false;
  });
}

async function init() {
  buildSwatches();
  wire();
  await op('ensure');
  const everything = await chrome.storage.local.get(null);
  for (const [key, value] of Object.entries(everything)) if (key.startsWith('np:')) notepads.set(key.slice(3), value);
  switchActive(everything.state?.activeId ?? null);
}

// Used by the automated Chrome harness.
Object.assign(globalThis, {
  insertClip,
  inNotePanel: { save, backupZip, importFile, state: () => ({ activeId, view, viewMode, sync: { ...sync, inflight: [...sync.inflight.keys()] } }) },
  checkInstallWarnings: async () => {
    if (!chrome.management?.getPermissionWarningsByManifest) {
      return { error: 'chrome.management.getPermissionWarningsByManifest unavailable' };
    }
    const manifest = await (await fetch(chrome.runtime.getURL('manifest.json'))).text();
    return { warnings: await chrome.management.getPermissionWarningsByManifest(manifest) };
  },
});

init().catch((error) => {
  console.error('in-note panel failed to start', error);
  showNotice(`in-note couldn't start: ${error.message}`, 'error');
});
