import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatHeaderTime, formatFullTime, offsetMinutes, isoWithOffset, zonedParts } from '../extension/lib/time.js';

const PARIS = { locale: 'en-GB', timeZone: 'Europe/Paris' };
const created = Date.UTC(2026, 11, 20, 13, 32); // 14:32 in Paris (CET, +01:00)

test('formatHeaderTime shows only the time for today', () => {
  assert.equal(formatHeaderTime(created, Date.UTC(2026, 11, 20, 22, 0), PARIS), '14:32');
});

test('formatHeaderTime adds the date for an earlier day this year', () => {
  assert.equal(formatHeaderTime(created, Date.UTC(2026, 11, 22, 9, 0), PARIS), '20 Dec · 14:32');
});

test('formatHeaderTime adds the year for an earlier year', () => {
  assert.equal(formatHeaderTime(created, Date.UTC(2027, 0, 2, 9, 0), PARIS), '20 Dec 2026 · 14:32');
});

test('formatHeaderTime decides "today" in the display time zone, not UTC', () => {
  // 23:30 UTC on Dec 20 is already Dec 21 in Paris.
  const lateUtc = Date.UTC(2026, 11, 20, 23, 30);
  assert.equal(formatHeaderTime(lateUtc, Date.UTC(2026, 11, 21, 8, 0), PARIS), '00:30');
});

test('formatHeaderTime follows the locale 12/24-hour convention', () => {
  assert.equal(formatHeaderTime(created, created, { locale: 'en-US', timeZone: 'Europe/Paris' }), '2:32 PM');
});

test('formatHeaderTime shows the current zone (travel)', () => {
  assert.equal(formatHeaderTime(created, created, { locale: 'en-GB', timeZone: 'America/New_York' }), '08:32');
});

test('formatFullTime includes weekday, date, time and zone', () => {
  const full = formatFullTime(created, PARIS);
  for (const part of ['Sunday', '20', 'December', '2026', '14:32', 'CET']) assert.match(full, new RegExp(part));
});

test('offsetMinutes handles winter, summer, UTC and half-hour zones', () => {
  assert.equal(offsetMinutes(created, 'Europe/Paris'), 60);
  assert.equal(offsetMinutes(Date.UTC(2026, 6, 1), 'Europe/Paris'), 120);
  assert.equal(offsetMinutes(created, 'UTC'), 0);
  assert.equal(offsetMinutes(created, 'America/New_York'), -300);
  assert.equal(offsetMinutes(created, 'Asia/Kolkata'), 330);
});

test('isoWithOffset keeps the creation zone offset (SPEC §6)', () => {
  assert.equal(isoWithOffset(created, 'Europe/Paris'), '2026-12-20T14:32:00+01:00');
  assert.equal(isoWithOffset(created, 'America/New_York'), '2026-12-20T08:32:00-05:00');
  assert.equal(isoWithOffset(created, 'Asia/Kolkata'), '2026-12-20T19:02:00+05:30');
});

test('zonedParts crosses midnight in the zone', () => {
  assert.deepEqual(zonedParts(Date.UTC(2026, 11, 20, 23, 30), 'Europe/Paris'), {
    date: '2026-12-21',
    time: '00:30',
    seconds: '00',
    offset: '+01:00',
  });
});
