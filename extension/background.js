// Spike background worker: wires the triggers (toolbar, shortcuts, right-click) to the page
// helper and logs what each trigger could do, so SPEC.md section 11 can be checked by hand.
import { normalizeSelectionText, formatClip } from './lib/text.js';

const MENU_ITEMS = [
  { id: 'open-notepad', title: 'Open notepad', contexts: ['page', 'selection', 'link', 'frame'] },
  { id: 'highlight', title: 'Highlight', contexts: ['selection'] },
  { id: 'copy', title: 'Copy to notepad', contexts: ['selection'] },
  { id: 'cite', title: 'Cite to notepad', contexts: ['selection'] },
  { id: 'show-highlights', title: 'Show highlights', contexts: ['page'] },
];
const CLIP_ACTIONS = new Set(['highlight', 'copy', 'cite']);
const DIAG_KEY = 'diag';
const DIAG_LIMIT = 50;

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.contextMenus.removeAll();
  for (const item of MENU_ITEMS) chrome.contextMenus.create(item);
});

// Must be called before any await in the listener: Chrome only honours the user
// gesture during the listener's first synchronous turn.
function openPanel(windowId) {
  return chrome.sidePanel.open({ windowId }).then(
    () => 'opened',
    (error) => `failed: ${error.message}`,
  );
}

chrome.action.onClicked.addListener((tab) => {
  const panel = openPanel(tab.windowId);
  handle({ trigger: 'toolbar/Alt+Shift+N', tab, panel, action: null });
});

chrome.commands.onCommand.addListener((command, tab) => {
  handle({ trigger: `shortcut:${command}`, tab, panel: null, action: command });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const panel = info.menuItemId === 'open-notepad' ? openPanel(tab.windowId) : null;
  const action = CLIP_ACTIONS.has(info.menuItemId) ? info.menuItemId : null;
  handle({ trigger: `menu:${info.menuItemId}`, tab, info, panel, action });
});

async function handle({ trigger, tab, info = null, panel, action }) {
  const entry = { at: Date.now(), trigger, url: info?.pageUrl ?? tab?.url ?? null };
  try {
    if (panel) entry.panel = await panel;
    if (info) {
      entry.frameUrl = info.frameUrl ?? null;
      if (info.selectionText !== undefined) {
        entry.menuText = info.selectionText;
        entry.menuTextHasLineBreaks = info.selectionText.includes('\n');
      }
    }
    const frameIds = info?.frameId ? [info.frameId] : undefined;
    const page = await withPage(tab.id, frameIds);
    entry.pageAccess = page.ok ? 'yes' : page.error;

    if (page.ok) {
      const selection = await callAgent(tab.id, frameIds, 'getSelectionInfo');
      entry.url = selection.href;
      entry.pageText = selection.text;
      entry.pageTextHasLineBreaks = selection.text.includes('\n');
      entry.inField = selection.inField;
      await restoreAndMaybeHighlight(tab.id, frameIds, selection, action, entry);
      if (action) await clip(action, selection.text, selection.href, entry);
    } else if (action) {
      // PDFs and restricted pages: only the right-click menu gives us the text.
      await clip(action, info?.selectionText ?? '', info?.pageUrl ?? null, entry);
    }
  } catch (error) {
    entry.error = error.message;
  }
  await badge(tab?.id, entry.error || entry.result === 'nothing selected' ? '!' : '✓');
  await log(entry);
}

async function withPage(tabId, frameIds) {
  try {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId, frameIds },
      func: () => Boolean(globalThis.__inNoteAgent),
    });
    if (!probe.result) {
      await chrome.scripting.executeScript({ target: { tabId, frameIds }, files: ['page/anchor.js', 'page/agent.js'] });
      await chrome.scripting.insertCSS({ target: { tabId, frameIds }, files: ['page/highlight.css'] });
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function callAgent(tabId, frameIds, method, args = []) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId, frameIds },
    func: (name, params) => globalThis.__inNoteAgent[name](...params),
    args: [method, args],
  });
  return result.result;
}

async function restoreAndMaybeHighlight(tabId, frameIds, selection, action, entry) {
  const key = `hl:${selection.href.split('#')[0]}`;
  const quotes = (await chrome.storage.local.get(key))[key] ?? [];
  if (action === 'highlight') {
    if (selection.inField) {
      entry.highlight = "can't highlight inside a text field (recorded only)";
    } else {
      const captured = await callAgent(tabId, frameIds, 'captureQuote');
      if (captured.error) entry.highlight = captured.error;
      else {
        quotes.push(captured.quote);
        await chrome.storage.local.set({ [key]: quotes });
      }
    }
  }
  const painted = await callAgent(tabId, frameIds, 'paint', [quotes]);
  entry.highlightsPlaced = painted.placed;
  entry.highlightsMissed = painted.missed;
}

async function clip(action, rawText, url, entry) {
  const text = normalizeSelectionText(rawText);
  if (!text) {
    entry.result = 'nothing selected';
    return;
  }
  const markdown = formatClip(text, { url: action === 'copy' ? null : url, marked: action === 'highlight' });
  try {
    await chrome.runtime.sendMessage({ type: 'clip', markdown });
    entry.result = 'sent to open panel';
  } catch {
    const { pendingClips = [] } = await chrome.storage.local.get('pendingClips');
    await chrome.storage.local.set({ pendingClips: [...pendingClips, markdown] });
    entry.result = 'panel closed: queued';
  }
}

async function badge(tabId, text) {
  if (tabId === undefined) return;
  await chrome.action.setBadgeText({ tabId, text });
  setTimeout(() => chrome.action.setBadgeText({ tabId, text: '' }), 2000);
}

async function log(entry) {
  const { [DIAG_KEY]: entries = [] } = await chrome.storage.local.get(DIAG_KEY);
  await chrome.storage.local.set({ [DIAG_KEY]: [entry, ...entries].slice(0, DIAG_LIMIT) });
}

// Read by the automated harness (spike/check-in-chrome.mjs).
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
