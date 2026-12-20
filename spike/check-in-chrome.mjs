// Automated part of the SPEC.md section 11 spike. Starts the installed Google Chrome with a
// throwaway profile, loads the extension through Chrome's DevTools pipe (no npm packages),
// and checks what can be checked without real clicks.
//
// Usage: node spike/check-in-chrome.mjs [output-dir]     (HEADED=1 to watch it run)
//
// Two copies are loaded: the real extension (exact SPEC §8 permissions) and a test-only copy
// that may reach the local fixture server, standing in for the access a user click would grant.
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { startFixtureServer } from './serve-fixtures.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const CHROME = process.env.CHROME_BIN ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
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
  delete manifest.commands;
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

  const server = await startFixtureServer();
  const base = `http://127.0.0.1:${server.port}`;

  const chrome = spawn(
    CHROME,
    [
      ...HEADLESS,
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
    const testWorker = (await openTab(`chrome-extension://${testId}/panel.html`, "typeof insertClip === 'function'")).session;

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
