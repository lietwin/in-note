# Spike: checks that need real clicks (~10 minutes)

Chrome doesn't let automation press the toolbar icon, open the right-click menu or fire extension
shortcuts, so these SPEC §11 checks need you. Everything else is covered by
`npm run spike:browser` (see SPEC §11 for its results).

The side panel has a **Diagnostics** list under the notepad. Each action you take adds an entry
showing what happened: `panel`, `pageAccess`, `menuText` / `pageText`, `result`. Red entries are
failures. Fill in the last column below as you go.

## Setup

1. Start the test pages (keep this terminal open):
   ```bash
   npm run spike:serve
   ```
2. In Chrome, open `chrome://extensions`, switch on **Developer mode** (top right), click
   **Load unpacked** and pick the `extension` folder of this repo.
3. Pin **in-note (spike)** from the puzzle-piece menu so its icon is visible.
4. Open `chrome://extensions/shortcuts` and note whether all 4 in-note shortcuts got their keys.
   If one is blank, Chrome found a clash.
5. Open http://127.0.0.1:8787/page.html

## Checks

| # | Do this | Expect | Result |
|---|---|---|---|
| 1 | Click the in-note toolbar icon | Panel opens. Diagnostics: `panel: "opened"`, `pageAccess: "yes"` | |
| 2 | Close the panel, press **Alt+Shift+N** | Same as 1 | |
| 3 | Close the panel, right-click the page → in-note ▸ **Open notepad** | Same as 1 | |
| 4 | Switch to another tab and back | Panel stays open, same text | |
| 5 | Select the first paragraph through "Glacier melt", right-click → in-note ▸ **Cite to notepad** | Clip appears in notepad. Diagnostics: `menuTextHasLineBreaks` vs `pageTextHasLineBreaks` (we expect page = true; note what menu says) | |
| 6 | Select a sentence, press **Alt+Shift+H** | Turns yellow. Notepad gets `> ==…== (url)`. `pageAccess: "yes"` | |
| 7 | Select text, press **Alt+Shift+C**, then **Alt+Shift+X** | Copy → quote only; Cite → quote + (url) | |
| 8 | Reload the page | Yellow is gone (expected) | |
| 9 | Click the toolbar icon | Yellow comes back. `highlightsPlaced` ≥ 1 | |
| 10 | Select text in the **cross-origin frame**, right-click → in-note ▸ **Highlight** | Note `pageAccess` and whether it turns yellow | |
| 11 | Click the **Sample PDF** link, select a line, right-click | Is **in-note** in the menu? If yes, **Cite to notepad**: clip should arrive with the PDF's address | |
| 12 | On the PDF, select a line and press **Alt+Shift+X** | Expect `!` badge, `pageAccess` = an error (shortcuts can't read PDF selections) | |
| 13 | Type a sentence in the notepad, click on the page, clip something with Alt+Shift+C, click back at the end of the notepad, press **Cmd+Z** | Only the clip disappears; your sentence stays | |
| 14 | On a `chrome://settings` tab, press Alt+Shift+X | `!` badge; panel log shows the access error | |

## When done

Paste the Result column back into the chat (or just the rows that surprised you).
