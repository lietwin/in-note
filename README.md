# in-note

Sticky notepads in Chrome's side panel for research reading. Select text on any page to
**highlight** it (yellow, saved per page), **copy** it, or **cite** it (quote + `(address)`) into the
open notepad. Notepads stay open across tabs and export as Markdown.

## Install (2 minutes)

in-note isn't on the Chrome Web Store; you load it from this folder.

1. Open `chrome://extensions` in Chrome.
2. Switch on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `extension` folder inside this repository.
4. Click the puzzle-piece icon in the toolbar and **pin** in-note (the yellow sticky).

Chrome shows no permission warning: in-note can only read a page after you act on it there.

To update after pulling new code: `chrome://extensions` → in-note → the circular **reload** arrow.

## Use

| To | Do |
|---|---|
| Open the notepad | Click the in-note icon, or **Alt+Shift+N** |
| Highlight | Select text → right-click → in-note ▸ **Highlight**, or **Alt+Shift+H** |
| Copy into the notepad | Select → right-click → in-note ▸ **Copy to notepad**, or **Alt+Shift+C** |
| Cite into the notepad | Select → right-click → in-note ▸ **Cite to notepad**, or **Alt+Shift+X** |
| Remove a highlight | Select highlighted text → right-click → in-note ▸ **Remove highlight** |
| See saved highlights again | Any in-note action on the page (icon, shortcut, menu) brings them back |
| Start a new notepad | **New** in the panel header |
| Switch notepads | **Notepads** → pick a sticky |
| Export | **Export** in the header downloads this notepad as Markdown |
| Back up everything | **Notepads → Back up all**: one `.zip` with every notepad, the Trash and your highlights |
| Restore or move notes | **Notepads → Import…** and pick a backup. It merges: nothing you have is deleted, older copies go to the Trash |
| Rename | Click the bold title, type, press Enter |
| Read your notes formatted | **Read** in the panel header (quotes as cards with their source, highlights in yellow); **Edit** to type. Double-click the text to switch to Edit. |

Clips go to the end of the active notepad, even when the panel is closed. Type your own notes
anywhere in between; everything saves automatically.

Change the shortcuts at `chrome://extensions/shortcuts`.

### Good to know

- **Highlights reappear when you use in-note on the page**, not by themselves on load. That's the
  price of the no-warning install.
- **PDFs:** use the right-click menu; shortcuts can't read a PDF selection. Highlights can't be
  drawn on PDFs, but the quote still goes into the notepad.
- **Chrome's own pages** (settings, Web Store, new tab) can't be read by any extension. The
  notepad still works for typing.
- **Notes live only in this Chrome profile.** Removing the extension deletes them, so use
  **Back up all** before uninstalling, and **Import** to restore. Deleted notepads stay in the Trash for 30 days.
- **Highlights are kept apart from notepads.** Deleting a notepad, even forever, doesn't delete the highlights
  you made on pages. Remove those on the page: right-click → in-note.

## Develop

See [AGENTS.md](AGENTS.md) for commands, layout and rules, and [SPEC.md](SPEC.md) for behaviour.
