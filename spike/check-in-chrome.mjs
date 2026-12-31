// Automated part of the SPEC.md section 11 spike. Starts the installed Google Chrome with a
// throwaway profile, loads the extension through Chrome's DevTools pipe (no npm packages),
// and checks what can be checked without real clicks.
//
// Usage: node spike/check-in-chrome.mjs [output-dir]     (HEADED=1 to watch it run)
// CHROME_BIN overrides the browser path; CHROME_ARGS adds flags (CI uses --no-sandbox).
//
// Two copies are loaded: the real extension (exact SPEC §8 permissions) and a test-only copy
// that may reach the local fixture server, standing in for the access a user click would grant.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startFixtureServer } from './serve-fixtures.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const DEFAULT_CHROME =
  process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome';
const CHROME = process.env.CHROME_BIN || DEFAULT_CHROME;
const EXTRA_ARGS = (process.env.CHROME_ARGS ?? '').split(/\s+/).filter(Boolean);
const OUT = path.resolve(process.argv[2] ?? path.join(ROOT, 'spike-out'));
const HEADLESS = process.env.HEADED ? [] : ['--headless'];

class Cdp {
  #nextId = 0;
  #pending = new Map();
  #write;

  constructor(write, read) {
    this.#write = write;
    let buffer = '';
    read.setEncoding('utf8');
    read.on('data', (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf('\0'); end !== -1; end = buffer.indexOf('\0')) {
        this.#onMessage(JSON.parse(buffer.slice(0, end)));
        buffer = buffer.slice(end + 1);
      }
    });
  }

  send(method, params = {}, sessionId = undefined) {
    const id = ++this.#nextId;
    this.#write.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
    return new Promise((resolve, reject) => this.#pending.set(id, { resolve, reject, method }));
  }

  failAll(error) {
    for (const { reject } of this.#pending.values()) reject(error);
    this.#pending.clear();
  }

  #onMessage(message) {
    if (message.id === undefined) return;
    const pending = this.#pending.get(message.id);
    this.#pending.delete(message.id);
    if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message}`));
    else pending.resolve(message.result);
  }
}

const results = [];
// pass: true / false for checks with an expected answer, null for observations.
function record(risk, check, pass, detail) {
  results.push({ risk, check, pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) });
}

async function waitFor(predicate, label, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate().catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function main() {
  await fs.rm(OUT, { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });

  const testCopy = path.join(OUT, 'extension-with-test-access');
  await fs.cp(path.join(ROOT, 'extension'), testCopy, { recursive: true });
  const manifestPath = path.join(testCopy, 'manifest.json');
  const manifest = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
  manifest.name += ' (test access)';
  manifest.host_permissions = ['http://127.0.0.1/*', 'http://localhost/*'];
  // Keep the commands (without them chrome.commands is undefined and the worker fails to
  // start), but drop their keys so the two copies don't compete for the same shortcuts.
  for (const command of Object.values(manifest.commands)) delete command.suggested_key;
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  const server = await startFixtureServer();
  const base = `http://127.0.0.1:${server.port}`;

  const chrome = spawn(
    CHROME,
    [
      ...HEADLESS,
      ...EXTRA_ARGS,
      '--remote-debugging-pipe',
      '--enable-unsafe-extension-debugging',
      `--user-data-dir=${path.join(OUT, 'profile')}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--window-size=1100,1400',
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] },
  );
  let stderr = '';
  chrome.stderr.on('data', (d) => (stderr += d));
  const cdp = new Cdp(chrome.stdio[3], chrome.stdio[4]);
  chrome.on('exit', (code) => cdp.failAll(new Error(`Chrome exited (${code}). stderr tail:\n${stderr.slice(-2000)}`)));

  const evaluate = async (sessionId, expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const attach = async (targetId) => (await cdp.send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  const attachWorker = async (extensionId) => {
    let target;
    await waitFor(async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      target = targetInfos.find((t) => t.type === 'service_worker' && t.url.startsWith(`chrome-extension://${extensionId}/`));
      return Boolean(target);
    }, `service worker of ${extensionId}`);
    const session = await attach(target.targetId);
    await cdp.send('Runtime.enable', {}, session);
    await waitFor(() => evaluate(session, "typeof spikeSelfChecks === 'function'"), `worker script of ${extensionId}`);
    return session;
  };
  const openTab = async (url, readyExpression) => {
    const { targetId } = await cdp.send('Target.createTarget', { url });
    const session = await attach(targetId);
    await waitFor(() => evaluate(session, readyExpression), url);
    return { session, targetId };
  };
  const screenshot = async (session, name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, session);
    await fs.writeFile(path.join(OUT, name), Buffer.from(data, 'base64'));
  };

  try {
    const { product } = await cdp.send('Browser.getVersion');
    record('-', 'Chrome version', null, product);

    const { id: realId } = await cdp.send('Extensions.loadUnpacked', { path: path.join(ROOT, 'extension') });
    record(6, 'Real manifest is accepted by Chrome', true, `extension id ${realId}`);
    const { id: testId } = await cdp.send('Extensions.loadUnpacked', { path: testCopy });
    const realWorker = await attachWorker(realId);
    // The test copy's worker isn't started by Chrome until it has work; its extension page has the same APIs.
    const testPanelTab = await openTab(`chrome-extension://${testId}/panel.html`, "typeof insertClip === 'function'");
    const testWorker = testPanelTab.session;

    // Risks 1 and 5: what the side-panel API allows without a click.
    const self = await evaluate(realWorker, 'spikeSelfChecks()');
    record(1, 'sidePanel.open() without a user action is refused', self.openWithoutGesture.startsWith('rejected'), self.openWithoutGesture);
    record(5, 'chrome.sidePanel.close() is available', null, self.hasSidePanelClose);

    // Risk 6: install warnings for the real permission set.
    const panel = await openTab(`chrome-extension://${realId}/panel.html`, "typeof checkInstallWarnings === 'function'");
    const warnings = await evaluate(panel.session, 'checkInstallWarnings()');
    record(6, 'No permission warning at install', Array.isArray(warnings.warnings) && warnings.warnings.length === 0, warnings);

    // Fixture page.
    const pageReady =
      "document.readyState === 'complete' && !window.__beforeReload && " +
      "document.getElementById('same').contentDocument?.getElementById('fp') !== null";
    const page = await openTab(`${base}/page.html`, pageReady);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 1250, deviceScaleFactor: 1, mobile: false }, page.session);
    const tabId = await evaluate(testWorker, "chrome.tabs.query({ url: 'http://127.0.0.1/*' }).then((tabs) => tabs[0].id)");
    const inPage = (expression) => evaluate(page.session, expression);

    const noGrant = await evaluate(
      realWorker,
      `chrome.scripting.executeScript({ target: { tabId: ${tabId} }, func: () => 1 }).then(() => 'allowed', (e) => 'refused: ' + e.message)`,
    );
    record('D4', 'Real extension cannot read a page until the user acts on it', noGrant.startsWith('refused'), noGrant);

    const inject = () =>
      evaluate(
        testWorker,
        `(async () => {
          const target = { tabId: ${tabId}, allFrames: true };
          await chrome.scripting.executeScript({ target, files: ['page/anchor.js', 'page/agent.js'] });
          await chrome.scripting.insertCSS({ target, files: ['page/highlight.css'] });
          return true;
        })()`,
      );
    const agent = (method, args = [], frameIds = null) =>
      evaluate(
        testWorker,
        `chrome.scripting.executeScript({
          target: { tabId: ${tabId}${frameIds ? `, frameIds: ${JSON.stringify(frameIds)}` : ''} },
          func: (m, a) => globalThis.__inNoteAgent[m](...a),
          args: [${JSON.stringify(method)}, ${JSON.stringify(args)}],
        }).then((r) => r[0].result)`,
      );
    const agentAllFrames = (method) =>
      evaluate(
        testWorker,
        `chrome.scripting.executeScript({
          target: { tabId: ${tabId}, allFrames: true },
          func: (m) => globalThis.__inNoteAgent[m](),
          args: [${JSON.stringify(method)}],
        }).then((r) => r.map((x) => ({ frameId: x.frameId, result: x.result })))`,
      );
    const installSelectHelper = () =>
      inPage(`window.__select = (startId, startText, endId, endText) => {
        const find = (id, text, atEnd) => {
          const walker = document.createTreeWalker(document.getElementById(id), NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const i = n.data.indexOf(text);
            if (i >= 0) return [n, atEnd ? i + text.length : i];
          }
          throw new Error('text not found: ' + text);
        };
        const range = document.createRange();
        range.setStart(...find(startId, startText, false));
        range.setEnd(...find(endId, endText, true));
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        return selection.toString();
      }; true`);
    const clearSelection = () => inPage('getSelection().removeAllRanges(); document.activeElement?.blur(); true');

    await inject();
    await installSelectHelper();

    // Risk 2: selected text keeps its line breaks.
    await inPage("__select('p1', 'Sea levels', 'li2', 'Glacier melt')");
    const multi = await agent('getSelectionInfo');
    record(2, 'Selection across paragraphs and list keeps line breaks', multi.text.includes('\n'), multi.text);
    await inPage("(() => { const f = document.getElementById('field'); f.focus(); f.setSelectionRange(0, 4); return true; })()");
    const field = await agent('getSelectionInfo');
    record(2, 'Selection inside a text field is read', field.inField && field.text === 'Text', field);
    await clearSelection();

    // Risk 4: capture, paint, find again.
    const selections = {
      p1: ['p1', 'Sea levels', 'p1', '2018.'],
      acrossBold: ['p2', 'oceans', 'p2', 'and melting'],
      repeatedB: ['dupB', 'The same', 'dupB', 'twice.'],
      darkSection: ['dark', 'Dark section', 'dark', 'contrast.'],
    };
    const quotes = [];
    for (const [name, args] of Object.entries(selections)) {
      await inPage(`__select(${args.map((a) => JSON.stringify(a)).join(', ')})`);
      const captured = await agent('captureQuote');
      record(4, `Capture highlight: ${name}`, Boolean(captured.quote), captured.quote?.exact ?? captured);
      if (captured.quote) quotes.push(captured.quote);
    }
    await clearSelection();

    let painted = await agent('paint', [quotes]);
    record(4, 'Paint 4 highlights', painted.placed === 4 && painted.missed === 0, painted);
    const placedOn = await agent('describePainted');
    const repeated = placedOn.filter((d) => d.text.startsWith('The same'));
    record(4, 'Repeated sentence lands on the selected copy (B, not A)', repeated.length === 1 && repeated[0].parentId === 'dupB', repeated);
    record(4, "Page's own scripts can see the highlight registry", null, await inPage("CSS.highlights.has('in-note')"));
    await screenshot(page.session, '1-highlights.png');

    await inPage('window.__beforeReload = true');
    await cdp.send('Page.reload', {}, page.session);
    await waitFor(() => inPage(pageReady), 'reload');
    await inject();
    await installSelectHelper();
    painted = await agent('paint', [quotes]);
    record(4, 'All highlights placed again after reload', painted.placed === 4 && painted.missed === 0, painted);

    await inPage('rerender()');
    const afterRerender = await agent('describePainted');
    const collapsed = afterRerender.filter((d) => d.collapsed).length;
    record(4, 'Framework-style re-render: highlights on replaced text', null, `${collapsed} of ${afterRerender.length} collapsed (invisible)`);
    painted = await agent('paint', [quotes]);
    record(4, 'Next in-note action restores them', painted.placed === 4, painted);

    await inPage("document.getElementById('p1').textContent = 'Sea levels rose 4.1 mm per year recently.'; true");
    painted = await agent('paint', [quotes]);
    record(4, 'Edited text is reported as could-not-place', painted.placed === 3 && painted.missed === 1, painted);

    await inPage(`(() => {
      const t = document.getElementById('host').shadowRoot.getElementById('shadowP').firstChild;
      getSelection().setBaseAndExtent(t, 0, t, 11);
      return true;
    })()`);
    const shadowText = await agent('getSelectionInfo');
    const shadowCapture = await agent('captureQuote');
    record(4, 'Shadow DOM: selected text readable (Copy/Cite)', shadowText.text === 'Shadow text', shadowText.text);
    record(4, 'Shadow DOM: highlight capture', null, shadowCapture);
    await clearSelection();

    await inPage(`(() => {
      const doc = document.getElementById('same').contentDocument;
      const t = doc.getElementById('fp').firstChild;
      doc.getSelection().setBaseAndExtent(t, 0, t, 16);
      return true;
    })()`);
    const frameCaptures = await agentAllFrames('captureQuote');
    const inFrame = frameCaptures.find((f) => f.frameId !== 0 && f.result?.quote);
    record(4, 'Same-origin frame: capture highlight', Boolean(inFrame), inFrame?.result.quote.exact ?? frameCaptures);
    if (inFrame) {
      const framePainted = await agent('paint', [[inFrame.result.quote]], [inFrame.frameId]);
      record(4, 'Same-origin frame: paint highlight', framePainted.placed === 1, framePainted);
    }
    await inPage("document.getElementById('same').contentDocument.getSelection().removeAllRanges(); true");
    await screenshot(page.session, '2-after-edits-and-frame.png');

    // Risk 3: clip insertion keeps undo history, with the panel unfocused (user is on the page).
    const notepad = "document.getElementById('notepad')";
    const undo = async () => {
      const key = { key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 4 };
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', commands: ['undo'], ...key }, panel.session);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key }, panel.session);
      return evaluate(panel.session, `${notepad}.value`);
    };
    await cdp.send('Target.activateTarget', { targetId: panel.targetId });
    await evaluate(panel.session, `${notepad}.value = ''; ${notepad}.focus(); true`);
    await cdp.send('Input.insertText', { text: 'My own note.' }, panel.session);
    await evaluate(panel.session, `${notepad}.blur(); true`);
    await cdp.send('Target.activateTarget', { targetId: page.targetId });
    const viaEditing = await evaluate(panel.session, `insertClip(${notepad}, '> A clip. (https://example.org)')`);
    const withClip = await evaluate(panel.session, `${notepad}.value`);
    record(3, 'Clip inserted through the editing pipeline while panel unfocused', viaEditing === true, withClip);
    await cdp.send('Target.activateTarget', { targetId: panel.targetId });
    await evaluate(panel.session, `${notepad}.focus(); true`);
    const undo1 = await undo();
    record(3, 'Cmd+Z removes the clip only', undo1 === 'My own note.', undo1);
    const undo2 = await undo();
    record(3, 'Second Cmd+Z removes the typed text', undo2 === '', undo2);

    await evaluate(panel.session, `${notepad}.focus(); true`);
    await cdp.send('Input.insertText', { text: 'Typed.' }, panel.session);
    await evaluate(panel.session, `${notepad}.value += '\\n\\n> Clip set via value.'; true`);
    record(3, 'Rejected approach (set .value): what Cmd+Z does', null, await undo());

    // ---- v1 flows, through the worker's real action handler (test copy: host access stands
    // in for the user's click) and the real side panel page.
    const testSw = await attachWorker(testId);
    const testPanel = testPanelTab.session;
    const runOn = (tab, action, info = null) =>
      evaluate(testSw, `inNoteDebug.runAction(${JSON.stringify(action)}, ${tab}, ${JSON.stringify(info)})`);
    const run = (action, info = null) => runOn(tabId, action, info);
    const activeNotepad = () =>
      evaluate(
        testSw,
        "chrome.storage.local.get('state').then(({ state }) => chrome.storage.local.get('np:' + state.activeId)).then((o) => Object.values(o)[0])",
      );
    const savedHighlights = () =>
      evaluate(testSw, "chrome.storage.local.get(null).then((all) => Object.entries(all).filter(([k]) => k.startsWith('hl:')))");
    const settle = (ms = 400) => new Promise((resolve) => setTimeout(resolve, ms));
    const panelValue = (session) => evaluate(session, "document.getElementById('notepad').value");
    const count = (haystack, needle) => haystack.split(needle).length - 1;
    const pageUrl = `${base}/page.html`;
    const reloadPage = async () => {
      await inPage('window.__beforeReload = true');
      await cdp.send('Page.reload', {}, page.session);
      await waitFor(() => inPage(pageReady), 'reload');
      await installSelectHelper();
    };

    await reloadPage();
    await inPage("__select('p1', 'Sea levels', 'p1', '2018.')");
    let outcome = await run('cite');
    let np = await activeNotepad();
    const citeLine = `> Sea levels rose 3.7 mm per year between 2006 and 2018. (${pageUrl})`;
    record('v1', 'Cite: quote + (URL) appended to the active notepad', np.body.endsWith(citeLine), { outcome, tail: np.body.slice(-120) });
    record('v1', 'Notepad takes the page title on its first clip', np.pageTitle === 'Fixture: Sea level rise', np.pageTitle);
    record('v1', 'Toast shown on the page', await inPage("Boolean(document.getElementById('in-note-toast-host'))"), outcome.text);

    await inPage("__select('p1', 'Sea levels', 'li2', 'Glacier melt')");
    outcome = await run('copy');
    np = await activeNotepad();
    record('v1', 'Copy: multi-paragraph quote, no URL', np.body.endsWith('> Thermal expansion\n> Glacier melt') && np.body.includes('> Warming oceans'), np.body.slice(-200));

    await inPage("__select('dupB', 'The same', 'dupB', 'twice.')");
    outcome = await run('highlight');
    np = await activeNotepad();
    record('v1', 'Highlight: ==marked== quote + (URL)', np.body.endsWith(`> ==The same sentence appears twice.== (${pageUrl})`), np.body.slice(-120));
    let saved = await savedHighlights();
    record('v1', 'Highlight saved for this page', saved.length === 1 && saved[0][1].length === 1, saved.map(([k, v]) => `${k}: ${v.length}`));
    let paintedNow = await agent('describePainted');
    record('v1', 'Highlight painted on the selected copy', paintedNow.length === 1 && paintedNow[0].parentId === 'dupB', paintedNow);
    outcome = await run('highlight');
    record('v1', 'Same text again: "Already highlighted", nothing written', outcome.text === 'Already highlighted' && (await activeNotepad()).rev === np.rev, outcome);
    await clearSelection();
    outcome = await run('copy');
    record('v1', 'Shortcut with no selection: "Select text first"', outcome.text === 'Select text first', outcome);

    await reloadPage();
    record('v1', 'After reload, before any in-note action: nothing painted', ((await agent('describePainted').catch(() => null)) ?? []).length === 0, 'D4');
    outcome = await run('open');
    paintedNow = await agent('describePainted');
    record('v1', 'Toolbar/open re-applies saved highlights', paintedNow.length === 1 && paintedNow[0].parentId === 'dupB', { outcome, paintedNow });
    await inPage("__select('dupB', 'same', 'dupB', 'sentence')");
    outcome = await run('remove');
    saved = await savedHighlights();
    record('v1', 'Remove highlight touching the selection', outcome.text === 'Removed 1 highlight' && saved.length === 0, outcome);
    await clearSelection();

    await settle();
    np = await activeNotepad();
    record('v1', 'Open panel shows clips as they arrive', (await panelValue(testPanel)) === np.body, (await panelValue(testPanel)).slice(-80));

    // Typing in the panel while a clip arrives, before the 400 ms autosave.
    await cdp.send('Target.activateTarget', { targetId: testPanelTab.targetId });
    await evaluate(testPanel, "(() => { const t = document.getElementById('notepad'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); return true; })()");
    await cdp.send('Input.insertText', { text: '\n\nMy typed thought.' }, testPanel);
    const typedLocally = (await panelValue(testPanel)).endsWith('My typed thought.');
    await inPage("__select('p2', 'Warming', 'p2', 'water.')");
    const raceOutcome = await run('cite');
    await settle(1200);
    np = await activeNotepad();
    const typedClip = `> Warming oceans expand, and melting ice adds water. (${pageUrl})`;
    const raceValue = await panelValue(testPanel);
    record(
      'v1',
      'Typing + clip at the same moment: both kept once, panel = storage',
      count(np.body, 'My typed thought.') === 1 && count(np.body, typedClip) === 1 && raceValue === np.body,
      { typedLocally, raceOutcome, typed: count(np.body, 'My typed thought.'), clip: count(np.body, typedClip), panelMatches: raceValue === np.body, tail: np.body.slice(-140) },
    );
    await cdp.send('Target.activateTarget', { targetId: page.targetId });

    const panel2 = await openTab(`chrome-extension://${testId}/panel.html`, "document.getElementById('notepad').value.length > 0");
    await inPage("__select('dark', 'Dark section', 'dark', 'contrast.')");
    await run('copy');
    await settle();
    np = await activeNotepad();
    const [v1, v2] = [await panelValue(testPanel), await panelValue(panel2.session)];
    record(
      'v1',
      'Two panels open: clip written once, both panels in sync',
      count(np.body, '> Dark section paragraph for contrast.') === 1 && v1 === np.body && v2 === np.body,
      { panel1: v1 === np.body, panel2: v2 === np.body },
    );
    await cdp.send('Target.closeTarget', { targetId: panel2.targetId });

    const exported = await evaluate(
      testPanel,
      `(async () => {
        let captured = null;
        const original = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { captured = { name: this.download, href: this.href }; };
        document.getElementById('btn-export').click();
        await new Promise((r) => setTimeout(r, 600));
        HTMLAnchorElement.prototype.click = original;
        return captured && { name: captured.name, text: await (await fetch(captured.href)).text() };
      })()`,
    );
    record(
      'v1',
      'Export: filename and front matter per SPEC §6',
      /^\d{4}-\d{2}-\d{2} \d{4} Fixture Sea level rise\.md$/.test(exported?.name) &&
        exported.text.startsWith('---\ntitle: "Fixture: Sea level rise"\ncreated: ') &&
        exported.text.includes(`\n# Fixture: Sea level rise\n\n`) &&
        exported.text.includes(citeLine),
      { name: exported?.name, head: exported?.text.slice(0, 120) },
    );

    const first = await activeNotepad();
    await evaluate(testPanel, "document.getElementById('btn-new').click(); true");
    await settle();
    const second = await activeNotepad();
    const firstNow = await evaluate(testSw, `chrome.storage.local.get('np:${first.id}').then((o) => Object.values(o)[0])`);
    record(
      'v1',
      'New notepad: next color, becomes active, previous kept unchanged',
      second.id !== first.id && second.color === 'pink' && first.color === 'yellow' && firstNow.body === first.body,
      { first: first.color, second: second.color },
    );
    await inPage("__select('li1', 'Thermal', 'li1', 'expansion')");
    await run('cite');
    const secondNow = await activeNotepad();
    record('v1', 'Clips go to the new notepad, titled from the page', secondNow.id === second.id && secondNow.body === `> Thermal expansion (${pageUrl})` && secondNow.pageTitle === 'Fixture: Sea level rise', secondNow.body);

    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 640, deviceScaleFactor: 2, mobile: false }, testPanel);
    await settle();
    await screenshot(testPanel, '3-panel.png');

    await evaluate(testPanel, "document.getElementById('btn-delete').click(); true");
    await settle();
    let afterDelete = await activeNotepad();
    const snackbar = await evaluate(testPanel, "!document.getElementById('snackbar').hidden");
    record('v1', 'Delete: moves to Trash, previous notepad becomes active, Undo offered', afterDelete.id === first.id && snackbar, { active: afterDelete.id === first.id, snackbar });
    await evaluate(testPanel, "document.getElementById('snack-undo').click(); true");
    await settle();
    afterDelete = await activeNotepad();
    record('v1', 'Undo restores it as the active notepad', afterDelete.id === second.id && !afterDelete.deletedAt, afterDelete.id === second.id);

    // Emptying a notepad and leaving it must never destroy its text (SPEC §4.4).
    const stored = (id) => evaluate(testSw, `chrome.storage.local.get('np:${id}').then((o) => Object.values(o)[0] ?? null)`);
    const clearEditor = "(() => { const t = document.getElementById('notepad'); t.value = ''; t.dispatchEvent(new Event('input')); })();";
    await evaluate(testPanel, `${clearEditor} document.getElementById('btn-new').click(); true`);
    await settle();
    const emptied = await stored(second.id);
    const fresh = await activeNotepad();
    const offered = await evaluate(testPanel, "!document.getElementById('snackbar').hidden && document.getElementById('snack-text').textContent");
    record('v1', 'Emptied notepad, then New: its text is in the Trash, Undo offered', Boolean(emptied?.deletedAt) && emptied.body === secondNow.body && fresh.body === '' && String(offered).includes('moved to Trash'), { body: emptied?.body, offered });
    await evaluate(testPanel, "document.getElementById('snack-undo').click(); true");
    await settle();
    const undone = await activeNotepad();
    const editorText = await evaluate(testPanel, "document.getElementById('notepad').value");
    record('v1', 'Undo brings the text back; the unused new notepad is discarded', undone.id === second.id && undone.body === secondNow.body && editorText === secondNow.body && (await stored(fresh.id)) === null, editorText);
    await evaluate(testPanel, `${clearEditor} inNotePanel.save().then(() => chrome.runtime.sendMessage({ op: 'activate', id: '${first.id}' })).then(() => true)`);
    await settle();
    const leftBehind = await stored(second.id);
    record('v1', 'Emptied notepad, then another one opened: its text is in the Trash', Boolean(leftBehind?.deletedAt) && leftBehind.body === secondNow.body, leftBehind?.body);
    await evaluate(testPanel, `chrome.runtime.sendMessage({ op: 'restore', id: '${second.id}', activate: true }).then(() => true)`);
    await settle();

    await evaluate(testPanel, "document.getElementById('btn-list').click(); true");
    await settle();
    await screenshot(testPanel, '4-list.png');
    await evaluate(testPanel, "document.getElementById('btn-back-list').click(); true");
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, testPanel);
    await settle();
    await screenshot(testPanel, '5-panel-dark.png');

    const chromeTab = await evaluate(testSw, "chrome.tabs.create({ url: 'chrome://version', active: false }).then((t) => t.id)");
    await settle(800);
    outcome = await runOn(chromeTab, 'cite');
    record('v1', 'Chrome page, shortcut: "in-note can\'t read this page"', outcome.text === "in-note can't read this page", outcome);
    outcome = await runOn(chromeTab, 'cite', { selectionText: 'Google Chrome', pageUrl: 'chrome://version/', frameId: 0 });
    np = await activeNotepad();
    record('v1', 'Chrome page, right-click: cited from the menu text', np.body.endsWith('> Google Chrome (chrome://version/)'), { outcome, tail: np.body.slice(-60) });

    const pdfUrl = `${base}/sample.pdf`;
    const pdfTab = await evaluate(testSw, `chrome.tabs.create({ url: ${JSON.stringify(pdfUrl)}, active: false }).then((t) => t.id)`);
    await settle(1500);
    outcome = await runOn(pdfTab, 'copy');
    record('v1', 'PDF, shortcut: "Use right-click on PDFs"', outcome.text === 'Use right-click on PDFs', outcome);
    outcome = await runOn(pdfTab, 'cite', { selectionText: 'PDF line one', pageUrl: pdfUrl, frameId: 0 });
    np = await activeNotepad();
    record('v1', 'PDF, right-click: cited with the PDF address', np.body.endsWith(`> PDF line one (${pdfUrl})`), { outcome, tail: np.body.slice(-80) });

    // ---- Read view (SPEC D15) and injection safety (plan risks R1, R2): hostile Markdown typed
    // straight into the notepad, the worst case, must render as text only.
    const hostile = [
      '<img src=x onerror="window.__pwned = 1">',
      '[click me](javascript:window.__pwned=2)',
      '> ==Marked quote== (https://example.org/source)',
      '<script>window.__pwned = 3</script>',
    ].join('\n\n');
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] }, testPanel);
    await cdp.send('Target.activateTarget', { targetId: testPanelTab.targetId });
    await evaluate(testPanel, `insertClip(document.getElementById('notepad'), ${JSON.stringify(hostile)}); inNotePanel.save().then(() => true)`);
    await evaluate(testPanel, "document.getElementById('btn-read').click(); true");
    await settle(500);
    const readerState = `(() => {
      const r = document.getElementById('reader');
      const allowed = new Set(['P', 'BR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION', 'UL', 'OL', 'LI', 'PRE', 'CODE', 'HR', 'STRONG', 'EM', 'MARK', 'A']);
      const all = [...r.querySelectorAll('*')];
      return {
        visible: !r.hidden && document.getElementById('notepad').hidden,
        unexpected: all.map((e) => e.tagName).filter((t) => !allowed.has(t)),
        withHandlers: all.filter((e) => [...e.attributes].some((a) => a.name.startsWith('on'))).length,
        unsafeLinks: [...r.querySelectorAll('a')].map((a) => a.href).filter((h) => !/^(https?:|mailto:)/.test(h)),
        cards: r.querySelectorAll('figure.clip').length,
        sources: [...r.querySelectorAll('figcaption')].map((c) => c.textContent),
        marks: [...r.querySelectorAll('mark')].map((m) => m.textContent),
        hostileShownAsText: r.textContent.includes('<img src=x onerror=') && r.textContent.includes('<script>'),
        pwned: window.__pwned ?? null,
      };
    })()`;
    const reader = await evaluate(testPanel, readerState);
    record(
      'read',
      'Read mode: quotes as cards with source link and yellow mark',
      reader.visible && reader.cards >= 2 && reader.sources.includes('— example.org ↗') && reader.marks.includes('Marked quote'),
      { cards: reader.cards, sources: reader.sources, marks: reader.marks },
    );
    record(
      'read',
      'Hostile HTML renders as text: no extra elements, no handlers, nothing ran',
      reader.unexpected.length === 0 && reader.withHandlers === 0 && reader.hostileShownAsText && reader.pwned === null,
      { unexpected: reader.unexpected, withHandlers: reader.withHandlers, pwned: reader.pwned },
    );
    record('read', 'javascript: link stays text', reader.unsafeLinks.length === 0, reader.unsafeLinks);
    record('read', 'Non-web cite source shown as text', reader.sources.includes('— chrome://version/'), reader.sources);
    await screenshot(testPanel, '6-read.png');

    const cardsBefore = reader.cards;
    await runOn(chromeTab, 'cite', { selectionText: 'Arrived in read mode', pageUrl: 'chrome://version/', frameId: 0 });
    await settle(700);
    np = await activeNotepad();
    const cardsAfter = (await evaluate(testPanel, readerState)).cards;
    record(
      'read',
      'Clip arriving in Read mode shows up live, stored once',
      cardsAfter === cardsBefore + 1 && count(np.body, 'Arrived in read mode') === 1 && (await panelValue(testPanel)) === np.body,
      { cardsBefore, cardsAfter },
    );

    const csp = await evaluate(
      testPanel,
      `new Promise((resolve) => {
        let violated = false;
        document.addEventListener('securitypolicyviolation', () => { violated = true; }, { once: true });
        const script = document.createElement('script');
        script.textContent = 'window.__inlineRan = true';
        document.body.append(script);
        setTimeout(() => resolve({ violated, ran: window.__inlineRan === true }), 300);
      })`,
    );
    record('read', 'Panel security policy blocks inline scripts', csp.violated && !csp.ran, csp);
    await evaluate(testPanel, "document.getElementById('btn-edit').click(); true");
    // ---- Backup and import (SPEC §6, D16, D17). Start with a highlight and a notepad in the
    // Trash, so the round trip covers both.
    await inPage("__select('p1', 'Sea levels', 'p1', '2018.')");
    await run('highlight');
    await clearSelection();
    await evaluate(
      testPanel,
      `(async () => {
        const send = async (message) => {
          const reply = await chrome.runtime.sendMessage(message);
          if (!reply.ok) throw new Error(reply.error);
          return reply.result;
        };
        const keep = inNotePanel.state().activeId;
        const id = await send({ op: 'newNotepad' });
        await send({ op: 'save', id, baseRev: 0, baseBody: '', body: 'A notepad in the Trash', writeId: 'harness' });
        await send({ op: 'trash', id });
        await send({ op: 'activate', id: keep });
        return true;
      })()`,
    );
    await settle(500);
    const storageSnapshot = () => evaluate(testSw, 'chrome.storage.local.get(null).then((all) => JSON.stringify(all, Object.keys(all).sort()))');
    const storedCounts = () =>
      evaluate(
        testSw,
        `chrome.storage.local.get(null).then((all) => {
          const np = Object.entries(all).filter(([k]) => k.startsWith('np:')).map(([, v]) => v);
          return { notepads: np.length, trashed: np.filter((n) => n.deletedAt).length, pages: Object.keys(all).filter((k) => k.startsWith('hl:')).length,
                   bodies: Object.fromEntries(np.map((n) => [n.id, n.body])) };
        })`,
      );
    const before = await storedCounts();
    const backup = await evaluate(
      testPanel,
      `(async () => {
        const b = await inNotePanel.backupZip();
        window.__backupBytes = b.bytes;
        const { unzip } = await import('./lib/zip.js');
        const entries = await unzip(b.bytes);
        const data = JSON.parse(new TextDecoder().decode(entries.find((e) => e.path === 'in-note.json').data));
        window.__backupJson = data;
        return { filename: b.filename, paths: entries.map((e) => e.path), notepads: data.notepads.length,
                 trashed: data.notepads.filter((n) => n.deletedAt).length, pages: Object.keys(data.highlights).length };
      })()`,
    );
    record(
      'backup',
      'Back up all: one zip with in-note.json (Trash and highlights included) and Markdown files',
      /^in-note backup \d{4}-\d\d-\d\d \d{4}\.zip$/.test(backup.filename) &&
        backup.paths.includes('in-note.json') && backup.paths.includes('in-note.md') && backup.paths.some((p) => p.startsWith('notepads/')) &&
        backup.notepads === before.notepads && backup.trashed === before.trashed && before.trashed > 0 && backup.pages === before.pages && before.pages > 0,
      { backup, before: { notepads: before.notepads, trashed: before.trashed, pages: before.pages } },
    );

    await evaluate(testSw, 'chrome.storage.local.clear().then(() => true)');
    await settle(500);
    const restored = await evaluate(testPanel, "inNotePanel.importFile(new File([window.__backupBytes], 'backup.zip', { type: 'application/zip' }))");
    await settle(500);
    const after = await storedCounts();
    const notice = await evaluate(testPanel, "document.getElementById('notice').textContent");
    record(
      'backup',
      'Import into an empty in-note restores everything',
      restored.added === before.notepads && after.notepads === before.notepads && after.trashed === before.trashed &&
        after.pages === before.pages && JSON.stringify(after.bodies) === JSON.stringify(before.bodies),
      { restored, notice, after: { notepads: after.notepads, trashed: after.trashed, pages: after.pages } },
    );
    const panelShows = await evaluate(testPanel, "document.getElementById('notepad').value.length > 0 && !document.getElementById('notepad').hidden");
    record('backup', 'Panel shows a notepad again after restoring', panelShows === true);

    const again = await evaluate(testPanel, "inNotePanel.importFile(new File([window.__backupBytes], 'backup.zip'))");
    record('backup', 'Importing the same backup twice changes nothing', again.added === 0 && again.updated === 0 && again.keptInTrash === 0 && again.highlights === 0, again);

    const conflict = await evaluate(
      testPanel,
      `(async () => {
        const data = structuredClone(window.__backupJson);
        const live = data.notepads.find((n) => !n.deletedAt);
        live.body += '\\n\\nEdited on another computer';
        live.updatedAt = Date.now() + 365 * 86400000;
        const summary = await inNotePanel.importFile(new File([JSON.stringify(data)], 'in-note.json', { type: 'application/json' }));
        return { summary, id: live.id };
      })()`,
    );
    await settle(500);
    const afterConflict = await storedCounts();
    record(
      'backup',
      'Conflicting import: newer copy wins, ours kept in Trash, future date clamped',
      conflict.summary.updated === 1 && conflict.summary.keptInTrash === 1 &&
        afterConflict.bodies[conflict.id].endsWith('Edited on another computer') && afterConflict.trashed === after.trashed + 1 &&
        Object.values(afterConflict.bodies).includes(before.bodies[conflict.id]),
      conflict.summary,
    );

    const untouched = await storageSnapshot();
    const hostileFile = await evaluate(
      testPanel,
      `(async () => {
        const data = '{"format":"in-note-backup","version":1,"notepads":[],"highlights":{"__proto__":[{"id":"x"}]}}';
        try {
          await inNotePanel.importFile(new File([data], 'evil.json'));
          return { refused: false };
        } catch (error) {
          return { refused: true, message: error.message, notice: document.getElementById('notice').textContent, polluted: ({}).id ?? null };
        }
      })()`,
    );
    const broken = await evaluate(
      testPanel,
      `inNotePanel.importFile(new File([window.__backupBytes.slice(0, 200)], 'broken.zip')).then(() => ({ refused: false }), (e) => ({ refused: true, message: e.message }))`,
    );
    record(
      'backup',
      'Hostile or broken backup refused with a message; storage unchanged',
      hostileFile.refused && /forbidden key/.test(hostileFile.notice) && hostileFile.polluted === null && broken.refused && (await storageSnapshot()) === untouched,
      { hostileFile, broken },
    );
    await screenshot(testPanel, '7-import.png');
  } finally {
    chrome.kill();
    await server.close();
  }
}

try {
  await main();
} catch (error) {
  record('!', 'Harness error', false, error.message);
}

const width = Math.max(...results.map((r) => r.check.length));
for (const r of results) {
  const mark = r.pass === true ? 'PASS' : r.pass === false ? 'FAIL' : 'INFO';
  console.log(`${mark}  [${r.risk}] ${r.check.padEnd(width)}  ${r.detail}`);
}
await fs.writeFile(path.join(OUT, 'results.json'), JSON.stringify(results, null, 2));
console.log(`\nResults and screenshots: ${OUT}`);
process.exitCode = results.some((r) => r.pass === false) ? 1 : 0;
