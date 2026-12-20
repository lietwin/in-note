# AGENTS.md

Guidance for any coding agent working in this repository (Claude Code, Codex, Cursor, Copilot, …).
Humans: the same rules apply.

## What this is

**in-note**: a Chrome extension for taking notes while reading. A sticky-style notepad lives in
Chrome's side panel and stays open across tabs. Selected text can be highlighted (yellow, saved per
page), copied into the notepad, or cited (quote + `(URL)`). Notepads export as Markdown.

- [`SPEC.md`](SPEC.md) is the source of truth. Read §1 (decisions) and §8 (permissions) before
  changing behaviour. If code and spec disagree, raise it; don't silently pick one.
- The current code is a **spike**: it exists to prove the risky Chrome APIs in SPEC §11, not to be
  the product. Keep it small and disposable.

## Layout

| Path | What |
|---|---|
| `extension/` | The unpacked MV3 extension (load it via `chrome://extensions` → Load unpacked). |
| `extension/background.js` | Module service worker: context menus, commands, page injection, clip routing. |
| `extension/panel.*` | Side panel: the notepad and a diagnostics list. |
| `extension/lib/text.js` | Pure functions: selection cleanup and clip formatting. Unit-tested. |
| `extension/page/` | Scripts and CSS injected into pages: `anchor.js` (find a saved quote again), `agent.js` (selection, capture, paint). |
| `tests/` | Unit tests, one file per source module (`lib/text.js` → `tests/test_text.js`). |
| `spike/` | Headless Chrome harness, local fixture server and pages, manual click checklist. |

## Commands

Requires Node ≥ 22 and Google Chrome (the harness uses `CHROME_BIN`, defaulting to the macOS path).

```bash
npm test                 # unit tests (node --test); must exit 0 before any commit
npm run spike:browser    # automated SPEC §11 checks in headless Chrome; HEADED=1 to watch
npm run spike:serve      # fixture pages on http://127.0.0.1:8787 for the manual checks
```

Click-only checks (toolbar icon, right-click menu, shortcuts) can't be automated; they're listed in
[`spike/MANUAL-CHECKS.md`](spike/MANUAL-CHECKS.md).

## Rules for changes

- **No dependencies.** Everything runs on Node built-ins and Chrome APIs. Adding a package needs the
  maintainer's approval, an exact pinned version and a clean `npm audit`.
- **Permissions are fixed by SPEC §8:** `sidePanel`, `storage`, `unlimitedStorage`, `contextMenus`,
  `activeTab`, `scripting`. No `host_permissions`, no content scripts declared in the manifest, no
  floating toolbar (decision D4). Any change here changes the install warning; it needs a spec change first.
- New logic gets unit tests. Never delete existing tests without the maintainer's say-so.
- Fail loudly: log or surface errors (the panel's diagnostics list exists for this); never swallow them.

## Chrome constraints the spike proved (SPEC §11)

Break these and features fail silently in real use:

- `chrome.sidePanel.open()` must be called **synchronously** in the user-gesture handler, before any
  `await`. Chrome refuses it otherwise.
- Page access exists only after a user action on that tab (`activeTab`). Inject with
  `chrome.scripting` at that moment; don't assume a page script is already there.
- Insert clips into the notepad with `document.execCommand('insertText')`. Setting
  `textarea.value` breaks Cmd+Z.
- Highlights are painted with the CSS Custom Highlight API (`CSS.highlights`, name `in-note`);
  the page's DOM is never modified. Text inside shadow DOM can be clipped but not painted.
- The service worker can be stopped at any time: keep state in `chrome.storage.local`, not in variables.

## Git

- Work on a branch named `<type>/<short-description>`; never commit directly to `master`.
- Commit messages: `<type>: <what changed>` (`feat`, `fix`, `refactor`, `chore`, `docs`, `test`).
- One logical change per commit. Never commit secrets, `.env` files or `spike-out/`.
- Don't push or force-push unless the maintainer asks.
