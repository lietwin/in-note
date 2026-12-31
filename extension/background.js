// Background worker: the single writer for notepads and highlights (SPEC §4.5), and the
// handler for every trigger (toolbar, shortcuts, right-click). Chrome may stop this worker at
// any time, so nothing here lives only in memory.
import { normalizeSelectionText, formatClip } from './lib/text.js';
import { cleanUrl, pageKey, hostnameOf } from './lib/url.js';
import {
  COLORS,
  appendClip,
  capTitle,
  createNotepad,
  displayTitle,
  isEmptyNotepad,
  isExpiredTrash,
  mergeSave,
  moveToTrash,
  nextColor,
  setBody,
  sortByEdited,
} from './lib/notepads.js';
import { systemTimeZone } from './lib/time.js';
import { mergeBackup, parseBackup } from './lib/backup.js';

const NOTEPAD_PREFIX = 'np:';
const HIGHLIGHTS_PREFIX = 'hl:';
const STATE_KEY = 'state';
const CLIP_ACTIONS = new Set(['highlight', 'copy', 'cite']);
const VERBS = { highlight: 'Highlighted', copy: 'Copied', cite: 'Cited' };
const LONG_CLIP = 500;

const MENU_ITEMS = [
  { id: 'open', title: 'Open notepad', contexts: ['page', 'selection', 'link', 'frame', 'image'] },
  { id: 'highlight', title: 'Highlight', contexts: ['selection'] },
  { id: 'copy', title: 'Copy to notepad', contexts: ['selection'] },
  { id: 'cite', title: 'Cite to notepad', contexts: ['selection'] },
  { id: 'remove', title: 'Remove highlight', contexts: ['selection'] },
  { id: 'show', title: 'Show highlights', contexts: ['page'] },
  { id: 'clear', title: 'Clear highlights on this page…', contexts: ['page'] },
];

// ---------------------------------------------------------------------------------------
// Storage: one writer. Every read-modify-write runs through `serial`, so a clip and a save
// can never interleave and overwrite each other.

let queue = Promise.resolve();
function serial(task) {
  const run = queue.then(task);
  queue = run.catch(() => {});
  return run;
}

const notepadKey = (id) => NOTEPAD_PREFIX + id;

async function getState() {
  const { [STATE_KEY]: state } = await chrome.storage.local.get(STATE_KEY);
  return state ?? { activeId: null, colorCursor: -1 };
}

async function getNotepad(id) {
  if (!id) return null;
  const { [notepadKey(id)]: notepad } = await chrome.storage.local.get(notepadKey(id));
  return notepad ?? null;
}

async function requireNotepad(id) {
  const notepad = await getNotepad(id);
  if (!notepad) throw new Error(`Notepad ${id} no longer exists`);
  return notepad;
}

function putNotepad(notepad) {
  return chrome.storage.local.set({ [notepadKey(notepad.id)]: notepad });
}

async function allNotepads() {
  const everything = await chrome.storage.local.get(null);
  return Object.entries(everything)
    .filter(([key]) => key.startsWith(NOTEPAD_PREFIX))
    .map(([, value]) => value);
}

async function discardIfEmpty(id) {
  const notepad = await getNotepad(id);
  if (!notepad || notepad.deletedAt || !isEmptyNotepad(notepad)) return;
  if (!notepad.clearedBody) {
    await chrome.storage.local.remove(notepadKey(id));
    return;
  }
  moveToTrash(notepad, Date.now());
  await putNotepad(notepad);
}

async function createActive(pageTitle) {
  const state = await getState();
  await discardIfEmpty(state.activeId);
  const color = nextColor(state.colorCursor);
  const notepad = createNotepad({
    id: crypto.randomUUID(),
    now: Date.now(),
    timeZone: systemTimeZone(),
    color,
    pageTitle,
  });
  await chrome.storage.local.set({
    [notepadKey(notepad.id)]: notepad,
    [STATE_KEY]: { activeId: notepad.id, colorCursor: COLORS.indexOf(color) },
  });
  return notepad;
}

/** The notepad clips go to; created (titled after the page) when there is none. */
async function ensureActive(pageTitle) {
  const state = await getState();
  const active = await getNotepad(state.activeId);
  if (active && !active.deletedAt) return active;
  return createActive(pageTitle);
}

async function clipInto(markdown, pageTitle) {
  const notepad = await ensureActive(pageTitle);
  setBody(notepad, appendClip(notepad.body, markdown));
  if (!notepad.pageTitle && pageTitle) notepad.pageTitle = capTitle(pageTitle);
  notepad.rev += 1;
  notepad.writer = 'clip';
  notepad.updatedAt = Date.now();
  await putNotepad(notepad);
  return notepad;
}

async function setActive(id) {
  const state = await getState();
  if (state.activeId !== id) await discardIfEmpty(state.activeId);
  await chrome.storage.local.set({ [STATE_KEY]: { ...state, activeId: id } });
}

async function purgeExpiredTrash() {
  const now = Date.now();
  const expired = (await allNotepads()).filter((notepad) => isExpiredTrash(notepad, now));
  if (expired.length) await chrome.storage.local.remove(expired.map((notepad) => notepadKey(notepad.id)));
}

async function getHighlights(key) {
  const { [HIGHLIGHTS_PREFIX + key]: quotes = [] } = await chrome.storage.local.get(HIGHLIGHTS_PREFIX + key);
  return quotes;
}

async function allHighlights() {
  const everything = await chrome.storage.local.get(null);
  return new Map(
    Object.entries(everything)
      .filter(([key]) => key.startsWith(HIGHLIGHTS_PREFIX))
      .map(([key, value]) => [key.slice(HIGHLIGHTS_PREFIX.length), value]),
  );
}

function setHighlights(key, quotes) {
  if (quotes.length === 0) return chrome.storage.local.remove(HIGHLIGHTS_PREFIX + key);
  return chrome.storage.local.set({ [HIGHLIGHTS_PREFIX + key]: quotes });
}

// Operations the side panel asks for. Each runs inside `serial`.
const OPS = {
  async ensure() {
    return (await ensureActive(null)).id;
  },
  async newNotepad() {
    return (await createActive(null)).id;
  },
  async activate({ id }) {
    const notepad = await requireNotepad(id);
    if (notepad.deletedAt) throw new Error('That notepad is in the Trash');
    await setActive(id);
  },
  async save({ id, baseRev, baseBody, body, writeId }) {
    const notepad = await requireNotepad(id);
    const merged = mergeSave(notepad, { baseRev, baseBody, body });
    if (merged !== notepad.body) {
      setBody(notepad, merged);
      notepad.updatedAt = Date.now();
    }
    notepad.rev += 1;
    notepad.writer = writeId;
    await putNotepad(notepad);
    return { rev: notepad.rev, body: notepad.body };
  },
  async setTitle({ id, title }) {
    const notepad = await requireNotepad(id);
    notepad.userTitle = capTitle(title);
    if (notepad.userTitle) delete notepad.clearedBody;
    notepad.updatedAt = Date.now();
    await putNotepad(notepad);
  },
  async setColor({ id, color }) {
    if (!COLORS.includes(color)) throw new RangeError(`Unknown color "${color}"`);
    const notepad = await requireNotepad(id);
    notepad.color = color;
    await putNotepad(notepad);
  },
  async trash({ id }) {
    const notepad = await requireNotepad(id);
    moveToTrash(notepad, Date.now());
    await putNotepad(notepad);
    const state = await getState();
    if (state.activeId !== id) return;
    const [next] = sortByEdited((await allNotepads()).filter((n) => !n.deletedAt));
    await chrome.storage.local.set({ [STATE_KEY]: { ...state, activeId: next?.id ?? null } });
  },
  async restore({ id, activate = false }) {
    const notepad = await requireNotepad(id);
    delete notepad.deletedAt;
    await putNotepad(notepad);
    if (activate) await setActive(id);
  },
  // The backup's content arrives as parsed JSON from the panel and is validated here again:
  // the worker trusts nothing it is sent (SPEC §6.2). One storage write, so a failure leaves
  // everything as it was.
  async importBackup({ backup }) {
    const now = Date.now();
    const incoming = parseBackup(backup, now);
    const current = { notepads: await allNotepads(), highlights: await allHighlights() };
    const merged = mergeBackup(current, incoming, now);
    const writes = {};
    for (const notepad of merged.notepads) writes[notepadKey(notepad.id)] = notepad;
    for (const [key, quotes] of merged.highlights) writes[HIGHLIGHTS_PREFIX + key] = quotes;
    if (Object.keys(writes).length) await chrome.storage.local.set(writes);
    const state = await getState();
    if (!state.activeId) {
      const [first] = sortByEdited((await allNotepads()).filter((n) => !n.deletedAt));
      if (first) await setActive(first.id);
    }
    return merged.summary;
  },
  async purge({ id }) {
    const notepad = await requireNotepad(id);
    if (!notepad.deletedAt) throw new Error('Only notepads in the Trash can be deleted forever');
    await chrome.storage.local.remove(notepadKey(id));
  },
};

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const op = OPS[message?.op];
  if (!op) return false;
  serial(() => op(message)).then(
    (result) => sendResponse({ ok: true, result }),
    (error) => {
      console.error(`in-note: ${message.op} failed`, error);
      sendResponse({ ok: false, error: error.message });
    },
  );
  return true;
});

// ---------------------------------------------------------------------------------------
// Triggers.

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  for (const item of MENU_ITEMS) chrome.contextMenus.create(item);
  await purgeExpiredTrash();
});

chrome.runtime.onStartup.addListener(() => purgeExpiredTrash());

// Must run before any await in a listener: Chrome only honours the user gesture during the
// listener's first synchronous turn (SPEC §11, risk 1).
function openPanel(windowId) {
  chrome.sidePanel.open({ windowId }).catch((error) => {
    console.error('in-note: side panel did not open', error);
  });
}

chrome.action.onClicked.addListener((tab) => {
  openPanel(tab.windowId);
  runAction('open', tab, null);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (CLIP_ACTIONS.has(command)) runAction(command, tab, null);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'open' && tab) openPanel(tab.windowId);
  runAction(info.menuItemId, tab, info);
});

async function runAction(action, tab, info) {
  let outcome;
  try {
    outcome = await perform(action, tab, info);
  } catch (error) {
    console.error(`in-note: ${action} failed`, error);
    outcome = { text: `in-note: ${error.message}`, level: 'error', page: null };
  }
  await report(tab, outcome);
  return outcome;
}

// ---------------------------------------------------------------------------------------
// Page access (activeTab: only after the user acted on this tab).

async function injectAgent(target) {
  const probes = await chrome.scripting.executeScript({ target, func: () => Boolean(globalThis.__inNoteAgent) });
  const missing = probes.filter((probe) => !probe.result).map((probe) => probe.frameId);
  if (missing.length === 0) return;
  const into = { tabId: target.tabId, frameIds: missing };
  await chrome.scripting.executeScript({ target: into, files: ['page/anchor.js', 'page/agent.js'] });
  await chrome.scripting.insertCSS({ target: into, files: ['page/highlight.css'] });
}

/** Injects the page helper and reads the selection in every frame Chrome lets us into. */
async function readPage(tab, info) {
  if (!tab || tab.id === undefined || tab.id < 0) return { ok: false, reason: 'no tab' };
  let target = { tabId: tab.id, allFrames: true };
  try {
    await injectAgent(target);
  } catch {
    target = { tabId: tab.id, frameIds: [0] };
    try {
      await injectAgent(target);
    } catch (error) {
      return { ok: false, reason: error.message };
    }
  }
  const results = await chrome.scripting.executeScript({
    target,
    func: () => globalThis.__inNoteAgent?.getSelectionInfo() ?? null,
  });
  const frames = results.filter((r) => r.result).map((r) => ({ frameId: r.frameId, ...r.result }));
  const top = frames.find((frame) => frame.frameId === 0);
  if (!top) return { ok: false, reason: 'top frame unreadable' };
  let selected;
  if (info?.frameId !== undefined) selected = frames.find((frame) => frame.frameId === info.frameId);
  if (!selected) {
    const withText = frames.filter((frame) => frame.text.trim());
    selected = withText.find((frame) => frame.hasFocus) ?? withText[0] ?? top;
  }
  return { ok: true, tabId: tab.id, target, top, selected };
}

async function callAgent(tabId, frameId, method, args = []) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: (name, params) => globalThis.__inNoteAgent[name](...params),
    args: [method, args],
  });
  return result.result;
}

async function paintAll(page, quotes) {
  const results = await chrome.scripting.executeScript({
    target: page.target,
    func: (all) => globalThis.__inNoteAgent?.paint(all) ?? null,
    args: [quotes],
  });
  return results.reduce(
    (sum, r) => ({ placed: sum.placed + (r.result?.placed ?? 0), missed: sum.missed + (r.result?.missed ?? 0) }),
    { placed: 0, missed: 0 },
  );
}

async function callTop(page, func, args) {
  const [result] = await chrome.scripting.executeScript({ target: { tabId: page.tabId, frameIds: [0] }, func, args });
  return result.result;
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

function missedNote(missed) {
  return missed ? `${plural(missed, 'highlight')} couldn't be placed (page changed)` : '';
}

function joinNotes(...notes) {
  return notes.filter(Boolean).join(' · ');
}

function isPdfUrl(url) {
  return typeof url === 'string' && /\.pdf($|[?#])/i.test(url);
}

// ---------------------------------------------------------------------------------------
// Actions.

async function perform(action, tab, info) {
  const page = await readPage(tab, info);
  if (!page.ok) return performWithoutPage(action, tab, info);

  const topHref = page.top.href;
  const key = pageKey(topHref);
  const pageTitle = page.top.title.trim() || hostnameOf(topHref);
  const quotes = await getHighlights(key);

  if (action === 'open' || action === 'show') {
    if (action === 'open') await serial(() => ensureActive(pageTitle));
    const painted = await paintAll(page, quotes);
    const shown = action === 'show' ? `${plural(painted.placed, 'highlight')} shown` : '';
    return { text: joinNotes(shown, missedNote(painted.missed)), level: painted.missed ? 'warn' : 'ok', page };
  }

  if (action === 'remove') {
    if (!page.selected.text.trim()) return { text: 'Select highlighted text first', level: 'warn', page };
    const { ids } = await callAgent(page.tabId, page.selected.frameId, 'touching', [quotes]);
    if (ids.length === 0) {
      await paintAll(page, quotes);
      return { text: 'No highlight in the selection', level: 'warn', page };
    }
    const remaining = await serial(async () => {
      const latest = (await getHighlights(key)).filter((quote) => !ids.includes(quote.id));
      await setHighlights(key, latest);
      return latest;
    });
    await paintAll(page, remaining);
    return { text: `Removed ${plural(ids.length, 'highlight')}`, level: 'ok', page };
  }

  if (action === 'clear') {
    if (quotes.length === 0) return { text: 'No highlights on this page', level: 'ok', page };
    const confirmed = await callTop(page, (count) => confirm(`Clear all ${count} in-note highlights on this page?`), [
      quotes.length,
    ]);
    if (!confirmed) return { text: '', level: 'ok', page };
    await serial(() => setHighlights(key, []));
    await paintAll(page, []);
    return { text: 'Highlights cleared on this page', level: 'ok', page };
  }

  if (!CLIP_ACTIONS.has(action)) throw new Error(`Unknown action "${action}"`);

  const isPdf = page.top.isPdf || isPdfUrl(topHref);
  const text = normalizeSelectionText(page.selected.text || info?.selectionText || '');
  if (!text) {
    await paintAll(page, quotes);
    if (isPdf) return { text: 'Use right-click on PDFs', level: 'warn', page };
    return { text: info ? 'Nothing to clip' : 'Select text first', level: 'warn', page };
  }

  let note = '';
  let current = quotes;
  if (action === 'highlight') {
    if (isPdf || !page.selected.text.trim()) note = "highlights can't be shown on this page (quote recorded)";
    else if (page.selected.inField) note = "can't highlight inside a text field (quote recorded)";
    else {
      const captured = await callAgent(page.tabId, page.selected.frameId, 'captureQuote', [quotes]);
      if (captured.duplicate) {
        await paintAll(page, quotes);
        return { text: 'Already highlighted', level: 'ok', page };
      }
      if (captured.error) note = "couldn't mark this text on the page (quote recorded)";
      else {
        const highlight = { ...captured.quote, id: crypto.randomUUID(), url: cleanUrl(topHref), createdAt: Date.now() };
        current = await serial(async () => {
          const latest = [...(await getHighlights(key)), highlight];
          await setHighlights(key, latest);
          return latest;
        });
      }
    }
  }
  const painted = await paintAll(page, current);
  const markdown = formatClip(text, { url: action === 'copy' ? null : cleanUrl(topHref), marked: action === 'highlight' });
  const notepad = await serial(() => clipInto(markdown, pageTitle));
  const size = text.length > LONG_CLIP ? ` (${text.length.toLocaleString()} characters)` : '';
  return {
    text: joinNotes(`${VERBS[action]} → ${displayTitle(notepad)}${size}`, note, missedNote(painted.missed)),
    level: note || painted.missed ? 'warn' : 'ok',
    page,
  };
}

/** Chrome pages, the Web Store, PDFs the helper can't enter: only the menu's text is available. */
async function performWithoutPage(action, tab, info) {
  const url = info?.pageUrl ?? tab?.url ?? null;
  const title = tab?.title?.trim() || (url ? hostnameOf(url) : null);
  if (action === 'open') {
    await serial(() => ensureActive(title));
    return { text: '', level: 'ok', page: null };
  }
  if (!CLIP_ACTIONS.has(action)) return { text: "in-note can't read this page", level: 'warn', page: null };
  const text = normalizeSelectionText(info?.selectionText ?? '');
  if (!text) {
    return { text: isPdfUrl(url) ? 'Use right-click on PDFs' : "in-note can't read this page", level: 'warn', page: null };
  }
  const markdown = formatClip(text, { url: action === 'copy' || !url ? null : cleanUrl(url), marked: action === 'highlight' });
  const notepad = await serial(() => clipInto(markdown, title));
  const note = action === 'highlight' ? "highlights can't be shown on this page (quote recorded)" : '';
  return { text: joinNotes(`${VERBS[action]} → ${displayTitle(notepad)}`, note), level: note ? 'warn' : 'ok', page: null };
}

// ---------------------------------------------------------------------------------------
// Feedback (SPEC §5.4): toast on the page, else the toolbar badge; always the open panel.

function showToast(text, level) {
  const HOST_ID = 'in-note-toast-host';
  document.getElementById(HOST_ID)?.remove();
  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'all:initial;position:fixed;top:12px;right:12px;z-index:2147483647;pointer-events:none;';
  const root = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  const background = level === 'ok' ? '#1f2328' : '#7a2e0e';
  style.textContent = `div{font:13px/1.4 system-ui,sans-serif;color:#fff;background:${background};padding:8px 12px;border-radius:8px;box-shadow:0 4px 14px rgba(0,0,0,.25);max-width:340px;opacity:0;transition:opacity .15s}`;
  const box = document.createElement('div');
  box.setAttribute('role', 'status');
  box.textContent = text;
  root.append(style, box);
  (document.body ?? document.documentElement).append(host);
  requestAnimationFrame(() => {
    box.style.opacity = '1';
  });
  setTimeout(() => host.remove(), 2000);
}

async function report(tab, { text, level, page }) {
  if (!text) return;
  chrome.runtime.sendMessage({ type: 'notice', text, level }).catch(() => {
    // No side panel open: the toast or badge below is the feedback.
  });
  if (page) {
    try {
      await chrome.scripting.executeScript({ target: { tabId: page.tabId, frameIds: [0] }, func: showToast, args: [text, level] });
      return;
    } catch (error) {
      console.warn('in-note: toast not shown, using badge', error);
    }
  }
  if (tab?.id === undefined || tab.id < 0) return;
  await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: level === 'ok' ? '#2e7d32' : '#b3261e' });
  await chrome.action.setBadgeText({ tabId: tab.id, text: level === 'ok' ? '✓' : '!' });
  setTimeout(() => chrome.action.setBadgeText({ tabId: tab.id, text: '' }).catch(() => {}), 2000);
}

// ---------------------------------------------------------------------------------------
// Hooks for the automated Chrome harness (spike/check-in-chrome.mjs). Not reachable from pages.

globalThis.inNoteDebug = Object.freeze({
  runAction: async (action, tabId, info = null) => {
    const outcome = await runAction(action, await chrome.tabs.get(tabId), info);
    return { text: outcome.text, level: outcome.level };
  },
});

globalThis.spikeSelfChecks = async () => {
  const [window] = await chrome.windows.getAll();
  let openWithoutGesture;
  try {
    await chrome.sidePanel.open({ windowId: window.id });
    openWithoutGesture = 'opened';
  } catch (error) {
    openWithoutGesture = `rejected: ${error.message}`;
  }
  return { hasSidePanelClose: typeof chrome.sidePanel.close === 'function', openWithoutGesture };
};
