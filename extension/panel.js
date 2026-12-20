import { clipSeparator } from './lib/text.js';

const notepad = document.getElementById('notepad');
const diagList = document.getElementById('diag');
const warningsOut = document.getElementById('warnings');
const BODY_KEY = 'spikeBody';
const SAVE_DELAY_MS = 400;

document.getElementById('time').textContent = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
}).format(new Date());

// Appends a clip without moving the user's caret, through the editing pipeline so
// Cmd+Z can undo it. Returns false if the browser refused (undo history then lost).
export function insertClip(textarea, markdown) {
  const hadFocus = document.activeElement === textarea;
  const { selectionStart, selectionEnd, scrollTop } = textarea;
  const atBottom = textarea.scrollTop + textarea.clientHeight >= textarea.scrollHeight - 4;
  const text = clipSeparator(textarea.value) + markdown;
  textarea.focus({ preventScroll: true });
  textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  const viaEditing = document.execCommand('insertText', false, text);
  if (!viaEditing) {
    textarea.value += text;
    console.error('insertClip: execCommand refused; clip appended without undo history');
  }
  textarea.setSelectionRange(selectionStart, selectionEnd);
  textarea.scrollTop = atBottom ? textarea.scrollHeight : scrollTop;
  if (!hadFocus) textarea.blur();
  return viaEditing;
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, SAVE_DELAY_MS);
}
function save() {
  clearTimeout(saveTimer);
  return chrome.storage.local.set({ [BODY_KEY]: notepad.value });
}

async function checkInstallWarnings() {
  if (!chrome.management?.getPermissionWarningsByManifest) {
    return { error: 'chrome.management.getPermissionWarningsByManifest unavailable' };
  }
  const manifest = await (await fetch(chrome.runtime.getURL('manifest.json'))).text();
  return { warnings: await chrome.management.getPermissionWarningsByManifest(manifest) };
}

function describe(entry) {
  const lines = [`${new Date(entry.at).toLocaleTimeString()}  ${entry.trigger}`];
  for (const [key, value] of Object.entries(entry)) {
    if (key === 'at' || key === 'trigger') continue;
    lines.push(`  ${key}: ${JSON.stringify(value)}`);
  }
  return lines.join('\n');
}

function renderDiag(entries = []) {
  diagList.replaceChildren(
    ...entries.map((entry) => {
      const li = document.createElement('li');
      li.textContent = describe(entry);
      if (entry.error || (entry.panel && entry.panel !== 'opened')) li.className = 'bad';
      return li;
    }),
  );
}

async function drainPendingClips() {
  const { pendingClips = [] } = await chrome.storage.local.get('pendingClips');
  if (pendingClips.length === 0) return;
  for (const markdown of pendingClips) insertClip(notepad, markdown);
  await chrome.storage.local.set({ pendingClips: [] });
  await save();
}

async function init() {
  const stored = await chrome.storage.local.get([BODY_KEY, 'diag']);
  notepad.value = stored[BODY_KEY] ?? '';
  renderDiag(stored.diag);
  await drainPendingClips();

  notepad.addEventListener('input', scheduleSave);
  document.addEventListener('visibilitychange', () => document.hidden && save());
  chrome.runtime.onMessage.addListener((message) => {
    if (message.type !== 'clip') return;
    insertClip(notepad, message.markdown);
    save();
  });
  chrome.storage.onChanged.addListener((changes) => changes.diag && renderDiag(changes.diag.newValue));
  document.getElementById('clear').addEventListener('click', () => chrome.storage.local.set({ diag: [] }));
  document.getElementById('check-warnings').addEventListener('click', async () => {
    warningsOut.textContent = JSON.stringify(await checkInstallWarnings());
  });
}

// Used by the automated harness.
Object.assign(globalThis, { insertClip, checkInstallWarnings });

init().catch((error) => {
  warningsOut.textContent = `Panel failed to start: ${error.message}`;
  warningsOut.className = 'bad';
  throw error;
});
