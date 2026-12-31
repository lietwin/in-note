# in-note: Chrome side-panel notepad with highlight, copy and cite

**Status:** spec v1.2: v1 built (`extension/`, 2026-12-20); spike and v1 automated results in §11
**1.0.1 (2026-12-31):** emptied notepads go to the Trash (§4.4); "Delete forever" says that highlights stay (§3.1).
**Goal (one sentence):** While reading any web page in Chrome, I can keep sticky-style notepads open in the side panel across tabs, send selected text into them (copy, cite, or highlight in yellow) and export them as Markdown.

---

## 1. Decisions

### 1.1 Decided by you (grilling round 1)

| # | Question | Decision |
|---|---|---|
| D1 | What do Copy and Cite do? | **Both write into the active notepad.** Copy = quote only. Cite = quote + `(URL)`. Normal clipboard copy stays Cmd+C. |
| D2 | Highlights | **Persist per page, and record the quote in the notepad**: like Cite, with the text marked `==…==` so highlights stand out in exports (your yes on §13). |
| D3 | Sticky header | **Bold title + time.** Title defaults to the source page's title (editable). Time shown beside it, date added when not today. `hh:ss` read as hours:minutes. |
| D4 | On-page UI and permissions | **Right-click menu + keyboard shortcuts only.** No floating toolbar, no "all websites" permission. |

**Consequence of D2 + D4 (accepted):** the extension can only touch a page after you act on it there (toolbar click, shortcut, right-click). So saved highlights **reappear when you do something with in-note on that page**, not automatically on load. See §5.3.

### 1.2 Decided by me, override if wrong

| # | Decision | Why |
|---|---|---|
| D5 | Use Chrome's native **Side Panel** (not a panel injected into the page). | It stays open across tab switches by itself and works on pages where injection is blocked. In-page panels break on strict pages and must be rebuilt per tab. |
| D6 | **One active notepad for all windows.** Each window's side panel shows the same active notepad. | Simplest mental model: "my current notepad". |
| D7 | Notepad body is **plain Markdown text** (a text editor, not rich text). | What you see is what you export. No converter, no formatting loss. |
| D8 | Clips are **appended at the end** of the active notepad. | You're on the page, not in the editor, when you clip, so a caret position would be stale. |
| D9 | Stickies live **in the side panel only**. No stickies pinned on top of web pages. | Pinned on-page stickies would need all-site access, which goes against D4. Listed as v2 in §10. |
| D10 | **Deleted notepads go to a Trash** for 30 days (restorable). | Losing notes is the worst failure for a notes tool. |
| D11 | Storage is **local to this Chrome profile** (`chrome.storage.local`). No cross-device sync. | Chrome's sync storage is capped at 100 KB total, too small for notes. |
| D12 | **Disabled in Incognito.** | Otherwise notes taken in Incognito would be saved to normal storage and outlive the private session. |
| D13 | Highlights are **stored per page, apart from notepads**. Deleting a notepad leaves its highlights. Removing a highlight leaves the notepad text. | The notepad body is free text you edit, so it can't reliably stay linked to page marks. |
| D14 | New notepad gets the **next color** in the palette. | Consecutive stickies are distinct at a glance. Changeable anytime. |
| D15 | **Read / Edit toggle.** Read shows the notepad formatted: quotes as cards with their source as a link, highlights in yellow, your Markdown (headings, lists, bold, links) formatted. Edit is the Markdown text. The Markdown stays the only stored form (D7). | A friendly view without a second data model or an editor library. in-note writes a small Markdown subset, so a built-in renderer is enough. |
| D16 | **Your in-note data is one backup file.** Back up all downloads a `.zip`: `in-note.json` (every notepad, the Trash and all highlights) plus readable Markdown. Import reads it back. | One file to keep, move to another computer or restore after uninstalling. Needs no new permission. Unzipped, it opens in Obsidian. |
| D17 | **Import merges, it never deletes.** New notepads are added. A notepad in both keeps the more recently edited copy; the other copy goes to the Trash. Highlights are combined per page. | Importing the wrong or an old file can't lose anything; it can always be undone from the Trash. |

---

## 2. Core flow

1. On an article, I click the in-note toolbar icon (or press the shortcut). The side panel opens on my active notepad. If I have none, a new one is created and titled after this page.
2. I select a sentence, right-click → **in-note ▸ Cite**. The quote with `(URL)` appears at the bottom of the notepad, and a small "Cited" toast confirms on the page.
3. I select another passage and press the Highlight shortcut. It turns yellow on the page and the quote + `(URL)` is added to the notepad.
4. I type my own thoughts in the notepad between clips.
5. I switch tabs. The panel stays open on the same notepad, and I keep clipping from the new page.
6. For a different topic I click **New notepad**. The old one stays in the list and the new one becomes active.
7. Next day I revisit the article, click the toolbar icon, and my yellow highlights come back.
8. I click **Export** to get a `.md` file.

---

## 3. Side panel

| Requirement | Detail |
|---|---|
| Open | Toolbar icon click, the "Open notepad" shortcut, or right-click ▸ in-note ▸ Open notepad. Each of these also re-applies saved highlights on the current page (§5.3). |
| Across tabs | The panel is global (one panel definition for all tabs), so it stays open while switching tabs in a window. |
| Across windows | Chrome opens the side panel per window. A second window needs its own click. Both panels show the same active notepad and stay in sync. |
| Close | The panel's own close button (Chrome's). **v1:** the toolbar icon only opens. Toggling with `sidePanel.close()` (exists in Chrome 159, §11) waits until its minimum Chrome version is confirmed. |
| Restart | The panel is closed after a browser restart. Reopening shows the last active notepad. |
| Width | Chrome lets the user resize it. Layout must work from 320 px. |

### 3.1 Panel views

- **Notepad view** (default): the active sticky fills the panel. Header: color band, **bold title**, time. Header actions: change color, export, notepad list, new notepad, delete. Below the header is the notepad, in **Read** or **Edit** mode (D15, toggle in the header, remembered per browser profile).
- **Read mode:** formatted notes. A quote ending in `(URL)` is a card with "— host ↗" linking to the source (only `http`, `https` and `mailto` addresses become links; others are shown as text). `==marks==` are yellow. Anything the renderer doesn't know (tables, HTML) is shown as plain text, never as markup. Clips arriving while you read appear right away. Double-click to switch to Edit.
- **Edit mode:** the Markdown text editor (§4.5).
- **List view:** all notepads as sticky cards (color, bold title, time, first line of text), most recently edited first. Clicking a card makes it active. Footer: **Back up all**, **Import…**, **Trash** (§6).
- **Trash view:** deleted notepads with "Restore" and "Delete forever" (with a confirmation that also says highlights on web pages are kept, D13). Items older than 30 days are purged when the extension starts.

---

## 4. Stickies (notepads)

### 4.1 Title

- Bold, editable inline (click → edit, Enter or blur saves, Esc cancels).
- **Default title = title of the source page**, decided as follows:
  - Created from a page via toolbar icon, shortcut or right-click: that page's title, right away.
  - Created with **New notepad** inside the panel: the panel can't read the current tab without more permissions (D4). The title shows "Untitled" until the **first clip**, then takes that clip's page title.
  - Once you type a title yourself, it's never overwritten.
- Page title empty → use the site's hostname. Long titles are cut with "…" in the header. The full title shows on hover and goes into the export in full.
- Clearing the title → falls back to the page-derived title, else "Untitled".

### 4.2 Timestamp

- Shows **creation time**, in the **current system time zone**, using the system's 12/24-hour preference.
- Format:
  - Created today: `14:32`
  - Earlier this year: `Dec 18 · 14:32`
  - Earlier year: `Dec 18, 2025 · 14:32`
- Hover: full date, time and time zone (`Thursday, 18 December 2025, 14:32 CET`).
- Stored as a UTC instant plus the time-zone name it was created in. Displays always use the current zone, so they shift if you travel. The export keeps the original offset (§6).
- If the panel stays open past midnight, "today" is re-evaluated whenever the panel regains focus.

### 4.3 Color

- Palette of 6: yellow, pink, blue, green, purple, orange. Each has a light-mode and a dark-mode shade. The title text must meet WCAG AA contrast on every shade.
- A new notepad gets the color after the most recently created one's (D14).
- Color is never the only cue: title and time are always visible.

### 4.4 New, switch, delete

- **New notepad:** creates an empty notepad, makes it active, and focuses its editor.
- **No empty piles:** a notepad with no text and no typed title is cleared away automatically when you switch away or create another one. If it **never had text** it is discarded. If you **emptied it**, it goes to the Trash with the text it had just before, and the Undo snackbar appears: a note never disappears without a way back (D10).
  - That text is kept as `clearedBody` until you leave the notepad, type or clip something new, or give it a title. Backups leave it out.
- **Switch:** pick a card in List view. Clips then go to that notepad.
- **Delete:** moves it to Trash (D10) and shows an Undo snackbar for 10 s. If it was the active notepad, the most recently edited remaining notepad becomes active. If none is left, the next clip creates a new one.

### 4.5 Editor

- Plain-text Markdown editor (monospace optional), autosaving ~400 ms after typing stops and immediately when the panel is hidden or closed.
- A clip arrives at the end of the text (D8), separated by one blank line. Your caret and scroll position are kept, unless you were already scrolled to the bottom: then it scrolls to show the clip.
- **A clip must never be lost** to a typing race or to a second window editing the same notepad. All writes go through one writer, and an incoming clip is merged into unsaved local text rather than overwritten by it.
- Two windows typing into the same notepad at the same moment: the last save wins for typed text. This is a known v1 limit (rare). Clips are still never lost.

---

## 5. On-page actions

### 5.1 Triggers

| Action | Right-click (on a selection) | Suggested shortcut* |
|---|---|---|
| Open notepad + show highlights | in-note ▸ Open notepad (also in the plain page menu) | `Alt+Shift+N` (toolbar action) |
| Highlight | in-note ▸ Highlight | `Alt+Shift+H` |
| Copy to notepad | in-note ▸ Copy to notepad | `Alt+Shift+C` |
| Cite to notepad | in-note ▸ Cite to notepad | `Alt+Shift+X` |
| Remove highlight | in-note ▸ Remove highlight (removes every highlight touching the selection) | none |
| Show highlights on this page | page menu: in-note ▸ Show highlights | none |
| Clear highlights on this page | page menu: in-note ▸ Clear highlights (asks to confirm) | none |

\*Chrome allows 4 suggested shortcuts per extension. You can change them at `chrome://extensions/shortcuts`. Check them for clashes with Chrome and macOS before release.

Menu items are labelled "Copy **to notepad**" / "Cite **to notepad**" so they aren't confused with Chrome's own Copy.

### 5.2 Clip format (in the notepad and in exports)

**Copy:**
```markdown
> Sea levels rose 3.7 mm per year between 2006 and 2018.
```

**Cite**: the URL goes in parentheses at the end of the last line.
```markdown
> Sea levels rose 3.7 mm per year between 2006 and 2018. (https://en.wikipedia.org/wiki/Sea_level_rise)
```

**Highlight**: same as Cite, with each line marked `==…==` (Obsidian's highlight syntax; it can't span lines, so each line gets its own marks).
```markdown
> ==Sea levels rose 3.7 mm per year between 2006 and 2018.== (https://en.wikipedia.org/wiki/Sea_level_rise)
```

**Multi-paragraph selection:**
```markdown
> First paragraph of the quote.
>
> Second paragraph. (https://example.org/article)
```

Text rules:
- Line breaks from the page are kept. Runs of spaces are collapsed. Leading and trailing blank lines are trimmed. Zero-width characters are removed. At most one blank line in a row.
- Characters at the start of a quoted line that Markdown would read as structure (`#`, `-`, `*`, `+`, `1.`, `>`, `|`, fenced code markers) are escaped with `\`. That way a quoted "# Title" stays text instead of becoming a heading.
- Markup inside quoted page text is neutralised, so a quote never becomes live HTML, a remote image (tracking pixel) or a wiki link when the export is opened in Obsidian, GitHub or similar: tag-like `<` (before a letter, `/`, `!` or `?`) becomes `\<`, `![` becomes `!\[`, `[[` becomes `\[[`. Backslashes before punctuation are doubled first, so page text can't cancel these escapes. Text you type yourself is never changed.
- Page titles are trimmed and cut to 500 characters (with "…") before they're stored; any page controls its own title.
- No length cap. Very large selections (e.g. select-all) are clipped in full, and the toast shows the character count.

URL rules (Cite and Highlight):
- Use the page's live address at the moment of the clip, which is right on single-page apps where the address changes without reloading.
- Remove tracking parameters: `utm_*`, `fbclid`, `gclid`, `mc_cid`, `mc_eid`, `igshid`. Other query parameters stay.
- Keep `#section` anchors. Remove Chrome text-fragment directives (`#:~:text=…`).
- Percent-encode `(` and `)` inside the URL (`%28`, `%29`) so the closing parenthesis of the cite is unambiguous. Example: `…/wiki/Mercury_%28planet%29`.
- Selection inside an embedded frame: cite the **top page's** address (what you see in the address bar). If it can't be read, use the frame's address.

### 5.3 Highlights

- **Look:** yellow background with black text, so it stays readable on dark pages. The page's HTML is not modified. Highlights are painted with Chrome's CSS Custom Highlight API, so page scripts and layouts aren't disturbed.
- **Effect:** marks the text on the page, saves the highlight for this page, and adds the `==marked==` quote + `(URL)` to the active notepad (D2).
- **Saved per page:** keyed by the cleaned URL without its `#anchor`. Each highlight stores the exact text plus ~32 characters before and after it, to find it again.
- **When they reappear (D4):** whenever you use in-note on that page: toolbar icon, any shortcut, any right-click action, or "Show highlights". Reloading the page clears them until the next such action.
- **Couldn't place:** if the page changed and a highlight's text isn't found exactly, it's skipped. The toast says "2 highlights couldn't be placed (page changed)". Their quotes are still in your notepad.
- **Duplicates:** highlighting text that is already highlighted does nothing ("Already highlighted"). Overlapping highlights are stored separately and drawn as one yellow area.
- **Removal:** select text touching a highlight → Remove highlight, or Clear highlights for the whole page. Removing never edits notepad text (D13).

### 5.4 Feedback

- On normal pages: a small toast at the top right ("Cited → *Sea level rise*"), gone after 2 s. It doesn't take focus and is isolated from the page's styles.
- Where nothing can be shown on the page (PDFs, Chrome pages): the toolbar icon shows a ✓ or ! badge for 2 s, and the open side panel shows the message.
- No text selected when a shortcut is pressed → "Select text first". Nothing is written.

---

## 6. Export, backup and import

- **Export** (notepad header): downloads one `.md` file for that notepad.
- **Back up all** (List view): downloads **one `.zip`**, `in-note backup 2026-12-20 1432.zip` (D16):

  | File in the zip | What |
  |---|---|
  | `in-note.json` | Everything: all notepads **including the Trash**, and all highlights. The file Import reads. |
  | `in-note.md` | All live notepads in one file, most recent first (layout below). |
  | `notepads/<filename>.md` | One file per live notepad, as Export makes it. A name used twice gets ` (2)`. |

  `in-note.json` holds `format: "in-note-backup"`, `version: 1`, `exportedAt`, `extensionVersion`, `notepads` (§7 records) and `highlights` (page key → list). The zip is stored uncompressed (notes are small; no library needed).
- The backup is **plain text**, including the address of every page you highlighted. The List view says so next to the button.
- Combined file layout (`in-note.md`): one front matter block at the top (`exported`, `count`), then for each notepad a `## Title` heading, an italic line `*Created 2026-12-20 14:32 +01:00 · yellow*`, its body unchanged, and a `---` divider.

**File for one notepad:**
```markdown
---
title: "Sea level rise – Wikipedia"
created: 2026-12-20T14:32:00+01:00
color: yellow
---

# Sea level rise – Wikipedia

> Sea levels rose 3.7 mm per year between 2006 and 2018. (https://en.wikipedia.org/wiki/Sea_level_rise)

My note: compare with the IPCC AR6 figure.
```
- The front matter makes the file import cleanly into Obsidian and similar apps. `color` is kept there because Markdown has no colors.
- `created` uses the offset of the time zone the notepad was created in.

**Filename:** `2026-12-20 1432 Sea level rise – Wikipedia.md`
- Date and time from creation, no `:` (not allowed in macOS Finder or Windows filenames).
- Title cleaned: remove `/ \ : * ? " < > |` and control characters, collapse spaces, trim dots and spaces at the ends, cut to 80 characters. Empty → `untitled`.
- Same name twice: Chrome adds ` (1)` itself.
- UTF-8, `\n` line endings, no byte-order mark.

### 6.1 Import
**Import…** (List view) takes an in-note backup: the `.zip`, the zip after Finder or Windows re-compressed it, or `in-note.json` on its own. It **merges** (D17):

| Notepad in the file | Result |
|---|---|
| Not here yet | Added (Trash state kept). |
| Here, identical | Skipped. |
| Here, the file's copy edited more recently | The file's copy replaces yours; **yours goes to the Trash** under a new id. |
| Here, yours edited more recently | Yours stays; **the file's copy goes to the Trash** under a new id. |

- Highlights are combined per page; one already here (same id) is skipped.
- Afterwards a notice says what happened: "Imported: 3 added, 1 updated, 1 older copy kept in Trash, 12 highlights".
- Importing the same file twice changes nothing.
- The editor is paused for the moment of the import, so typing can't overwrite a notepad the import updates.

### 6.2 An imported file is untrusted
A backup can come from anyone, so Import treats it as hostile input:

- **Zip reading:** sizes come from the zip's directory. Limits: 50 MB file, 100 MB unpacked per entry (checked while unpacking), 10,000 entries. Only `in-note.json` is read and nothing is written to disk. Checksums are verified.
- **Content:** strictly validated, field by field, and rebuilt from known fields only; unknown fields are dropped. Rejected: `__proto__`, `constructor` and `prototype` keys; ids that aren't in-note ids; unknown colors; time zones Chrome doesn't know; titles over 500 characters, bodies over 5 MB, highlights over 10,000 characters; a backup from a newer in-note version.
- **Dates in the future** are set to the import time, so a crafted file can't win every later merge.
- **All or nothing:** the worker validates the file again itself and stores the result in one write. On any problem nothing changes and a notice names it ("Can't import this backup: notepads[3].createdTz is not a known time zone").
- Imported notes are shown like any other note: as text, never as markup (§9 Read view).
---

## 7. Data and storage

```
Notepad   { id, userTitle (typed, or null), pageTitle (source page, or null), color,
            createdAt (UTC ms), createdTz (IANA name), updatedAt,
            body (Markdown string), rev, writer, deletedAt?,
            clearedBody? (only while an untitled notepad is emptied, §4.4) }
Highlight { id, exact, prefix, suffix, startHint, frameKey (null = top page),
            url, createdAt }                       stored as hl:<pageKey> → Highlight[]
State     { activeId, colorCursor }                stored as state; notepads as np:<id>
```

- One storage entry per notepad and per page's highlights, so a keystroke rewrites one notepad, not everything.
- Shown title = `userTitle`, else `pageTitle`, else "Untitled" (§4.1). `rev` and `writer` let the panel tell its own saves from clips and other windows (§4.5).
- `chrome.storage.local` with `unlimitedStorage` (the default cap is 10 MB).
- **Uninstalling the extension deletes every note.** Chrome does this and it can't be prevented. Mitigation: **Back up all** is one click away in List view, the risk is stated there, and **Import** restores the backup (§6).
- The background worker can be stopped by Chrome at any time (Manifest V3). No state may live only in memory. Menus are registered on install and update.

---

## 8. Permissions

| Permission | Used for | Install warning |
|---|---|---|
| `sidePanel` | The notepad panel | none |
| `storage`, `unlimitedStorage` | Notes and highlights | none |
| `contextMenus` | Right-click actions | none |
| `activeTab` | Access to the page you just acted on | none |
| `scripting` | Read the selection, paint highlights, show the toast on that page | none |

- **No** host permissions, **no** `tabs`, **no** `downloads` (export uses a normal file download from the panel).
- Expected result: **Chrome shows no permission warning at install.** Verify on the first build.
- Manifest: `"incognito": "not_allowed"` (D12). Minimum Chrome: **116** (side panel opening from a click).

---

## 9. Edge cases

### Side panel and windows
| Case | Behavior |
|---|---|
| Switch tab while the panel is open | Panel stays, same notepad. |
| Two windows, both panels open | Same active notepad in both, kept in sync. Switching the active notepad in one switches it in the other. |
| Clip while the panel is closed | Clip is saved to the active notepad and the toast confirms. The panel doesn't pop open. |
| Clip when no notepad exists | A notepad is created, titled after this page, and receives the clip. |
| Active notepad deleted in window A while window B clips | Clip goes to the new active notepad (§4.4). Never to Trash. |
| Panel open across midnight | Times re-evaluate when the panel regains focus. |

### Stickies and time
| Case | Behavior |
|---|---|
| Created in Paris, viewed in New York | Header shows New York time. Export keeps `+01:00`. |
| Daylight-saving change | Correct, because times are stored as UTC instants. |
| Page title is empty, just a URL, or 300 characters | Hostname / as-is / cut with "…" (full on hover and in export). |
| User clears the title | Falls back to the page title, else "Untitled". |
| New notepad, then switch away without typing | Discarded, no empty sticky left behind. |

### Read view
| Case | Behavior |
|---|---|
| A note contains `<img onerror=…>`, `<script>` or other HTML (typed, imported, or from a page) | Shown as text. The panel never turns note text into markup, and its security policy blocks scripts, forms, frames and remote images as a second layer. |
| A link to `javascript:`, `data:`, `file:` or another non-web address | Shown as text, not a link. |
| A link whose text names a different site than its target | The card footer and the link's tooltip show the real address. Look-alike (Unicode) domains show in their raw `xn--` form. |
| Very long notepad or very long line | Read mode re-renders after a short pause; lines over 10,000 characters are shown as plain text. |

### Selecting and clipping
| Case | Behavior |
|---|---|
| Nothing selected | "Select text first". Nothing written. |
| Selection inside a text box or input field | Copy and Cite work (text read from the field). Highlight records the quote in the notepad and says "can't highlight inside a text field". |
| Selection spans paragraphs, lists or tables | Line breaks kept (§5.2). Table cells separated by spaces. |
| Selection only covers images | "Nothing to clip". |
| Select-all on a long page | Clipped in full. Toast shows the character count. |
| Selection inside an embedded frame | Text clipped. Cite uses the top page URL. Highlight works if Chrome allows access to that frame, otherwise it's recorded in the notepad only, with a message. |
| Text inside web components (shadow DOM) | Copy and Cite work. Highlight records the quote in the notepad but can't mark the page (spike-tested gap). |
| Canvas-drawn pages (Google Docs, Figma) | Chrome exposes no selection there. "Nothing to clip". Known limitation. |
| Quoted text starts with `#`, `-`, `>` | Escaped so it stays text (§5.2). |
| Quoted text contains `<img onerror=…>`, `![](tracker)` or `[[note]]` | Escaped (§5.2): shown as text, never live markup, a remote image or a wiki link in any Markdown app. |

### URLs and citing
| Case | Behavior |
|---|---|
| Single-page app changed its URL without a reload | Cite uses the live URL. |
| Tracking parameters | Removed (§5.2). |
| URL contains parentheses (Wikipedia) | `(` `)` percent-encoded. |
| Text-fragment link (`#:~:text=`) | Directive removed. |
| Local `file://` page | Works only if "Allow access to file URLs" is on for in-note. Otherwise "Enable file access in chrome://extensions". The cite shows the local path. |

### Highlights
| Case | Behavior |
|---|---|
| Revisit page, don't touch in-note | No highlights shown (D4 trade-off). |
| Revisit page, use any in-note action | All saved highlights painted again. |
| Page content changed | Unmatched highlights skipped and counted in the toast. Quotes stay in the notepad. |
| Same text appears several times on the page | The surrounding text and the position hint pick the right one. |
| Page re-renders after load (single-page app, infinite scroll) | Highlights on replaced content disappear until the next in-note action. |
| Highlight on a dark page | Black text on yellow, readable. |
| Same page opened with `?utm_source=…` or `#section` | Same saved highlights (cleaned key). |
| Same article at a different address (AMP, mobile `m.` site) | Treated as a different page. Known limit. |
| Delete the notepad that recorded a highlight | Highlight stays on the page (D13). |

### Restricted pages
| Page | Behavior |
|---|---|
| `chrome://` pages, new tab page, Chrome Web Store, other extensions' pages | Chrome blocks extensions there. The panel works for typing. Clipping shows "in-note can't read this page" via badge and panel. |
| PDF in Chrome's viewer | Copy and Cite through the right-click menu (Chrome supplies the selected text and the PDF's address). Shortcuts can't read the selection, so they show "Use right-click on PDFs". Highlight records into the notepad only ("highlights can't be shown on PDFs"). Verify in the spike (§11). |
| `view-source:` and `about:blank` | Same as `chrome://`. |

### Storage, export and data safety
| Case | Behavior |
|---|---|
| Panel closed mid-typing | Pending text saved immediately on hide/close. |
| Browser crash | At most the last ~400 ms of typing lost. |
| Uninstall | All data deleted by Chrome. Warned next to Back up all; Import restores a backup. |
| Backup imported on another computer, or after reinstalling | Everything comes back, Trash and highlights included. Highlights reappear on your next in-note action on each page. |
| Same backup imported twice | Nothing changes. |
| Old backup imported over newer notes | Your newer notes stay; the old copies go to the Trash (D17). |
| Backup re-zipped by Finder or Windows (compressed, extra `__MACOSX` files) | Read normally. |
| Damaged, truncated or crafted backup | Refused with a notice naming the problem; nothing changes (§6.2). |
| Backup from a newer in-note | Refused: "Update in-note, then import it again". |
| Title with `/` or `:` | Cleaned in the filename only. The title in the file keeps them. |
| Export of an empty notepad | Allowed: front matter and heading only. |
| Notes contain emoji or non-Latin text | UTF-8 throughout. Filenames keep them, minus forbidden characters. |

---

## 10. Out of scope for v1

| Item | Why it's out / what it would take |
|---|---|
| Highlights reappearing automatically on page load | Needs all-site access. v2: an **optional** "Show highlights automatically" setting that asks for that access only when switched on. The install stays warning-free. |
| Floating toolbar next to selections | Same permission as above. Could ship with the same optional setting. |
| Stickies pinned on top of web pages | Same permission, plus positioning on changing layouts. |
| Search across notepads | Nice, not asked. Strong v2 candidate once there are many notepads. |
| Sync across devices / cloud backup | Chrome's sync storage is too small. Needs an external service. Backup + Import (§6) covers moving notes by hand. |
| Encrypted backups | A backup is plain text. Password-protected backups are a v2 candidate. |
| A live folder (vault) kept in sync | Chrome's folder access may ask again every session; needs a spike first. |
| Rich text editing, images in notes | Plain Markdown keeps export lossless. |
| Highlight colors other than yellow | Not asked. |
| Choosing a target notepad from the right-click menu | Switch notepads in the panel instead. |
| Fuzzy re-anchoring for changed pages | Needs a diff library. Exact match only in v1. |

---

## 11. Technical risks: spike results (2026-12-20, Chrome 159)

Spike code: `extension/` (test build), `spike/check-in-chrome.mjs` (automated, `npm run spike:browser`), `spike/MANUAL-CHECKS.md` (click-only checks).

| # | Risk | Automated result | Still needs a click test |
|---|---|---|---|
| 1 | Opening the panel from each trigger | Confirmed that `sidePanel.open()` is **refused without a user action**, so it must be called first thing in each click/shortcut/menu handler, before any `await`. The spike does this and doesn't use Chrome's "open panel on icon click" option. | Yes: toolbar icon, Alt+Shift+N, right-click ▸ Open notepad (manual checks 1–3). |
| 2 | Selection text with line breaks | **Pass.** Text read from the page keeps line breaks between paragraphs and list items. Text inside form fields is read correctly. | Compare with what the right-click menu supplies, and PDFs (checks 5, 11, 12). |
| 3 | Clip insertion and undo | **Pass.** Inserting through the browser's editing pipeline works while the panel isn't focused. Cmd+Z removes only the clip, a second Cmd+Z the typed text. Setting the text directly was confirmed bad: Cmd+Z then does nothing. | Same in the real side panel (check 13). |
| 4 | Painted highlights on live pages | **Pass** for: text across bold/inline tags, the right one of two identical sentences, black-on-yellow on dark backgrounds, same-origin frames, re-placing after reload, edited text reported as couldn't-place. **Re-render:** highlights on replaced text vanish until the next in-note action, then come back (as designed). **Web components (shadow DOM):** Copy/Cite read the text, but a highlight can't be captured there. v1 records the quote only. **Note:** the page's own scripts can see in-note's highlight layer (harmless, but a page could clear it). | Cross-origin frames (check 10). |
| 5 | Toggle-close from the toolbar icon | `chrome.sidePanel.close()` **exists in Chrome 159**, so the icon can toggle. Before relying on it: confirm the first Chrome version that has it, or raise `minimum_chrome_version`. | No |
| 6 | No-warning install | **Pass.** Chrome accepts the manifest and reports **no permission warnings** for the §8 set. Without a user action the extension is refused access to pages, which confirms D4. | No |

**v1 automated run (2026-12-20, Chrome 159, `npm run spike:browser`): 45 pass, 0 fail.** Through the worker's real action handler and the real panel: cite/copy/highlight formats, page title on first clip, toast, duplicate highlight, "Select text first", highlights back after reload + toolbar, remove highlight, live panel update, typing while a clip arrives (both kept once), two panels in sync, export filename and front matter, new notepad color and target, delete + undo, Chrome pages and PDFs (shortcut message, right-click cite). Still click-only: `spike/MANUAL-CHECKS.md`.

**v1 manual test (2026-12-21):** the maintainer installed the unpacked build in their own Chrome and used it in a real session: **works**. This covers the click-only triggers that automation can't press (toolbar icon, right-click menu, shortcuts) under real `activeTab` access. Results per row of `spike/MANUAL-CHECKS.md` were not reported, so individual rows (cross-origin frames, PDFs, Cmd+Z in the panel) aren't confirmed one by one.

## 12. Acceptance criteria

1. Clicking the toolbar icon on any normal page opens the side panel with the active notepad. Switching tabs keeps it open and unchanged.
2. With text selected, each of Highlight / Copy to notepad / Cite to notepad works from **both** right-click and its shortcut, and appends the exact format in §5.2 to the active notepad.
3. Cite output ends with ` (URL)` where URL is cleaned per §5.2. A Wikipedia URL with parentheses round-trips correctly.
4. A highlight shows in yellow, survives a reload, and reappears after any in-note action on that page. If the text was edited out, the toast reports it.
5. **New notepad** creates a new sticky with the next color and becomes the clip target. The previous one is still in List view, unchanged.
6. The sticky header shows the bold title and the time (hours:minutes, system 12/24-hour setting, system time zone; date added when not today). The title defaults to the source page title and keeps a typed title.
7. Export produces a `.md` file whose name, front matter and body match §6, and which opens correctly in a Markdown viewer.
8. Deleting a notepad moves it to Trash. Restore brings it back intact. Emptying an untitled notepad and leaving it does the same.
9. Install shows no permission warning. The extension is unavailable in Incognito.
10. Restricted pages and PDFs behave as in §9, with a message and no silent failure.

---

## 13. Open questions (none blocking)

- ~~Highlight vs Cite marker~~: resolved, highlights use `==text==` (D2, §5.2).
- **Shortcut keys** in §5.1 are placeholders. Do you have muscle memory from another tool to match?
