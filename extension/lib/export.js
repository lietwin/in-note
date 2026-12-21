// Markdown export (SPEC §6).
import { displayTitle } from './notepads.js';
import { isoWithOffset, zonedParts } from './time.js';

const FORBIDDEN = /[/\\:*?"<>|\u0000-\u001F\u007F]/g;
const MAX_NAME = 80;

/** Title cleaned for a filename: forbidden characters removed, at most 80 characters. */
export function sanitizeFilename(title) {
  const cleaned = String(title)
    .replace(/\s+/g, ' ')
    .replace(FORBIDDEN, '')
    .replace(/^[\s.]+|[\s.]+$/g, '');
  const cut = [...cleaned].slice(0, MAX_NAME).join('').replace(/[\s.]+$/, '');
  return cut || 'untitled';
}

function yamlString(value) {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function stamp(instant, timeZone) {
  const p = zonedParts(instant, timeZone);
  return `${p.date} ${p.time.replace(':', '')}`;
}

/** "2026-12-20 1432 Sea level rise – Wikipedia.md" */
export function notepadFilename(notepad) {
  return `${stamp(notepad.createdAt, notepad.createdTz)} ${sanitizeFilename(displayTitle(notepad))}.md`;
}

/** One notepad as a Markdown file: front matter, # title, body unchanged. */
export function notepadMarkdown(notepad) {
  const title = displayTitle(notepad);
  const head = [
    '---',
    `title: ${yamlString(title)}`,
    `created: ${isoWithOffset(notepad.createdAt, notepad.createdTz)}`,
    `color: ${notepad.color}`,
    '---',
    '',
    `# ${title}`,
    '',
  ].join('\n');
  return notepad.body ? `${head}\n${notepad.body.replace(/\n*$/, '\n')}` : head;
}

/** "in-note export 2026-12-20 1432.md" */
export function combinedFilename(now, timeZone) {
  return `in-note export ${stamp(now, timeZone)}.md`;
}

/** All notepads in one file, in the order given (callers pass most recent first). */
export function combinedMarkdown(notepads, now, timeZone) {
  const parts = ['---', `exported: ${isoWithOffset(now, timeZone)}`, `count: ${notepads.length}`, '---', ''];
  for (const notepad of notepads) {
    const created = zonedParts(notepad.createdAt, notepad.createdTz);
    parts.push(`## ${displayTitle(notepad)}`, '');
    parts.push(`*Created ${created.date} ${created.time} ${created.offset} · ${notepad.color}*`, '');
    if (notepad.body.trim()) parts.push(notepad.body.replace(/\n*$/, ''), '');
    parts.push('---', '');
  }
  return parts.join('\n');
}
