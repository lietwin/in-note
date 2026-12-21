// Sticky timestamps (SPEC §4.2) and export dates (§6). `locale` and `timeZone` are
// parameters only so tests are deterministic; the extension passes undefined (system values).

function dayKey(instant, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

/** "14:32" / "08:32" with a 24-hour clock, "2:32 PM" with a 12-hour clock. */
function formatClock(instant, locale, timeZone) {
  const { hourCycle } = new Intl.DateTimeFormat(locale, { timeZone, hour: 'numeric' }).resolvedOptions();
  const hour = hourCycle === 'h23' || hourCycle === 'h24' ? '2-digit' : 'numeric';
  return new Intl.DateTimeFormat(locale, { timeZone, hour, minute: '2-digit' }).format(instant);
}

/** Header time: "14:32" today, "Dec 18 · 14:32" this year, "Dec 18, 2025 · 14:32" before. */
export function formatHeaderTime(createdAt, now, { locale, timeZone } = {}) {
  const time = formatClock(createdAt, locale, timeZone);
  if (dayKey(createdAt, timeZone) === dayKey(now, timeZone)) return time;
  const sameYear = dayKey(createdAt, timeZone).slice(0, 4) === dayKey(now, timeZone).slice(0, 4);
  const date = new Intl.DateTimeFormat(locale, {
    timeZone,
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(createdAt);
  return `${date} · ${time}`;
}

/** Hover text: "Thursday, 18 December 2025 at 14:32 CET" (wording follows the locale). */
export function formatFullTime(createdAt, { locale, timeZone } = {}) {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(createdAt);
}

/** UTC offset of `timeZone` at `instant`, in minutes (Paris in winter: 60). */
export function offsetMinutes(instant, timeZone) {
  const name = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longOffset' })
    .formatToParts(instant)
    .find((part) => part.type === 'timeZoneName').value;
  const match = /^GMT(?:([+-])(\d{2}):(\d{2}))?$/.exec(name);
  if (!match) throw new Error(`offsetMinutes: unexpected offset "${name}" for ${timeZone}`);
  if (!match[1]) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

function formatOffset(minutes) {
  const sign = minutes < 0 ? '-' : '+';
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

/**
 * Wall-clock parts of `instant` in `timeZone`: { date: "2026-12-20", time: "14:32",
 * seconds: "00", offset: "+01:00" }.
 */
export function zonedParts(instant, timeZone) {
  const offset = offsetMinutes(instant, timeZone);
  const iso = new Date(instant + offset * 60_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16), seconds: iso.slice(17, 19), offset: formatOffset(offset) };
}

/** "2026-12-20T14:32:00+01:00" */
export function isoWithOffset(instant, timeZone) {
  const p = zonedParts(instant, timeZone);
  return `${p.date}T${p.time}:${p.seconds}${p.offset}`;
}

/** The system time zone's IANA name, e.g. "Europe/Paris". */
export function systemTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}
