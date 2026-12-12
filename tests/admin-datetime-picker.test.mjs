import test from 'node:test';
import assert from 'node:assert/strict';
import { validGardenDate } from '../src/garden-content.js';
import { buildCalendarMonth, formatDisplayDate, formatGardenDateParts, localOffsetString, nowLocalIso, parseGardenDateParts, timeZoneKind } from '../admin/datetime-picker.js';

test('date-time parsing preserves wall-clock dates, offsets and date-only values', () => {
  const dateOnly = parseGardenDateParts('2026-11-15');
  assert.deepEqual({ year: dateOnly.year, month: dateOnly.month, day: dateOnly.day, hasTime: dateOnly.hasTime }, { year: 2026, month: 11, day: 15, hasTime: false });
  assert.equal(formatGardenDateParts(dateOnly), '2026-11-15');
  assert.equal(timeZoneKind('2026-11-15'), '');

  const localPhoto = parseGardenDateParts('2026-11-15T18:30:45');
  assert.equal(localPhoto.hasTime, true);
  assert.equal(localPhoto.hour, 18);
  assert.equal(localPhoto.minute, 30);
  assert.equal(localPhoto.second, 45);
  assert.equal(localPhoto.offset, '');
  assert.equal(formatGardenDateParts(localPhoto), '2026-11-15T18:30:45');
  assert.equal(timeZoneKind('2026-11-15T18:30:45'), 'unspecified');

  const jstPhoto = parseGardenDateParts('2026-11-15T18:30:00+0900');
  assert.equal(jstPhoto.offset, '+09:00');
  assert.equal(formatGardenDateParts(jstPhoto), '2026-11-15T18:30:00+09:00');
  assert.equal(timeZoneKind('2026-11-15T18:30:00+09:00'), 'offset');

  assert.equal(parseGardenDateParts('2026-02-29'), null);
  assert.equal(parseGardenDateParts('not-a-date'), null);
});

test('journal UTC timestamps convert to local wall-clock time while nowLocalIso emits valid offset timestamps', () => {
  const utc = '2026-06-15T12:34:56.000Z';
  const expected = new Date(utc);
  const converted = parseGardenDateParts(utc, { convertUtcToLocal: true });
  assert.equal(converted.year, expected.getFullYear());
  assert.equal(converted.month, expected.getMonth() + 1);
  assert.equal(converted.day, expected.getDate());
  assert.equal(converted.hour, expected.getHours());
  assert.equal(converted.minute, expected.getMinutes());
  assert.equal(converted.second, expected.getSeconds());
  assert.equal(converted.offset, localOffsetString(expected));

  const generated = nowLocalIso({ now: expected });
  assert.equal(validGardenDate(generated), true);
  assert.equal(Date.parse(generated), expected.valueOf());
});

test('calendar month builder returns 42 Monday-first cells with accurate leap-year boundaries', () => {
  const feb2024 = buildCalendarMonth(2024, 2);
  assert.equal(feb2024.length, 42);
  assert.equal(feb2024.filter(cell => cell.inMonth).length, 29);
  assert.equal(feb2024.find(cell => cell.inMonth).iso, '2024-02-01');
  assert.equal(feb2024.filter(cell => cell.inMonth).at(-1).iso, '2024-02-29');

  const feb2026 = buildCalendarMonth(2026, 2);
  assert.equal(feb2026.length, 42);
  assert.equal(feb2026.filter(cell => cell.inMonth).length, 28);
  assert.equal(feb2026[0].iso, '2026-01-26'); // Feb 1, 2026 is Sunday -> Monday-first starts Jan 26
});

test('display formatter formats readable dates and handles empty values cleanly', () => {
  assert.equal(formatDisplayDate(null, { empty: '待补拍摄时间' }), '待补拍摄时间');
  assert.equal(formatDisplayDate('2026-11-15'), '2026.11.15');
  assert.equal(formatDisplayDate('2026-11-15T08:05:09'), '2026.11.15 08:05');
  assert.equal(formatDisplayDate('2026-11-15T08:05:09', { showSeconds: true }), '2026.11.15 08:05:09');
});
