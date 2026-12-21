# Checks that need real clicks (~10 minutes)

Chrome doesn't let automation press the toolbar icon, open the right-click menu or fire extension
shortcuts, so these checks need you. Everything else is covered by `npm run spike:browser`
(see SPEC §11).

Each action shows its result as a small message at the top right of the page (or a ✓ / ! on the
toolbar icon where the page can't show one), and again at the bottom of the side panel.
Fill in the last column as you go.

## Setup

1. Start the test pages (keep this terminal open):
   ```bash
   npm run spike:serve
   ```
2. Install in-note as described in [README.md](../README.md), and pin its icon.
3. Open `chrome://extensions/shortcuts` and note whether all 4 in-note shortcuts got their keys.
   If one is blank, Chrome found a clash.
4. Open http://127.0.0.1:8787/page.html

## Checks

| # | Do this | Expect | Result |
|---|---|---|---|
| 1 | Click the in-note toolbar icon | Panel opens on a sticky | |
| 2 | Close the panel, press **Alt+Shift+N** | Same as 1 | |
| 3 | Close the panel, right-click the page → in-note ▸ **Open notepad** | Same as 1 | |
| 4 | Switch to another tab and back | Panel stays open, same text | |
| 5 | Select the first paragraph through "Glacier melt", right-click → in-note ▸ **Cite to notepad** | Quote with line breaks kept, `(http://127.0.0.1:8787/page.html)` at the end | |
| 6 | Select a sentence, press **Alt+Shift+H** | Turns yellow. Notepad gets `> ==…== (url)` | |
| 7 | Select text, press **Alt+Shift+C**, then **Alt+Shift+X** | Copy → quote only; Cite → quote + (url) | |
| 8 | Reload the page | Yellow is gone (expected) | |
| 9 | Click the toolbar icon | Yellow comes back | |
| 10 | Select text in the **cross-origin frame**, right-click → in-note ▸ **Highlight** | Note whether it turns yellow or says "quote recorded" | |
| 11 | Click the **Sample PDF** link, select a line, right-click → in-note ▸ **Cite to notepad** | Clip arrives with the PDF's address | |
| 12 | On the PDF, select a line and press **Alt+Shift+X** | "Use right-click on PDFs" | |
| 13 | Type a sentence in the notepad, click on the page, clip something with Alt+Shift+C, click back at the end of the notepad, press **Cmd+Z** | Only the clip disappears; your sentence stays | |
| 14 | On a `chrome://settings` tab, press Alt+Shift+X | ! badge, "in-note can't read this page" in the panel | |
| 15 | In the panel, click **Read** | Quotes as cards with "— host ↗" links, highlights yellow. Click a source link: opens in a new tab | |
| 16 | Stay in Read, cite something from the page | The new card appears without switching modes | |
| 17 | Notepads → **Back up all**, then open the downloaded `.zip` in Finder | `in-note.json`, `in-note.md` and a `notepads/` folder with one `.md` per notepad | |
| 18 | Remove in-note at `chrome://extensions`, load it again, then Notepads → **Import…** the backup | All notepads, the Trash and highlights are back; notice "Imported: … added" | |

## Runs

| Date | Build | Who | Outcome |
|---|---|---|---|
| 2026-12-21 | v1 (`90e06ef`) | Maintainer, own Chrome, real research session | Works. Rows above not reported one by one. |

## When done

Paste the Result column back into the chat (or just the rows that surprised you).
