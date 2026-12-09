const test = require('node:test');
const assert = require('node:assert/strict');
const { nextAfter, cleanRecurrence, isDue, afterSuccess, afterFailure, resumed } = require('../extensions/tasks/recurrence');

const at = (s) => new Date(s).getTime();
const iso = (s) => new Date(s).toISOString();
const NOW = at('2026-03-10T12:00:00Z');

test('a hourly schedule keeps its minute and skips what was missed', () => {
  const rec = { every: 2, unit: 'hours', nextRunAt: iso('2026-03-09T01:15:00Z') };
  assert.equal(nextAfter(rec, NOW), iso('2026-03-10T13:15:00Z'));
});

test('a run exactly at now moves to the next one', () => {
  const rec = { every: 30, unit: 'minutes', nextRunAt: iso('2026-03-10T12:00:00Z') };
  assert.equal(nextAfter(rec, NOW), iso('2026-03-10T12:30:00Z'));
});

test('a future run stays where it is', () => {
  const rec = { every: 1, unit: 'days', nextRunAt: iso('2026-03-12T09:00:00Z') };
  assert.equal(nextAfter(rec, NOW), iso('2026-03-12T09:00:00Z'));
});

test('days and weeks keep the local time of day', () => {
  const start = new Date(2026, 0, 5, 9, 0);
  const later = new Date(2026, 6, 1, 12, 0).getTime();
  const daily = new Date(nextAfter({ every: 1, unit: 'days', nextRunAt: start.toISOString() }, later));
  assert.deepEqual([daily.getHours(), daily.getMinutes(), daily.getDate()], [9, 0, 2]);
  const weekly = new Date(nextAfter({ every: 1, unit: 'weeks', nextRunAt: start.toISOString() }, later));
  assert.equal(weekly.getDay(), start.getDay());
  assert.equal(weekly.getHours(), 9);
});

test('cleanRecurrence defaults the first run to one interval from now', () => {
  assert.deepEqual(cleanRecurrence({ every: '3', unit: 'hours' }, null, NOW), {
    every: 3,
    unit: 'hours',
    nextRunAt: iso('2026-03-10T15:00:00Z'),
  });
});

test('cleanRecurrence accepts a chosen first run and moves a past one forward', () => {
  const chosen = iso('2026-03-11T08:00:00Z');
  assert.equal(cleanRecurrence({ every: 1, unit: 'days', nextRunAt: chosen }, null, NOW).nextRunAt, chosen);
  const past = cleanRecurrence({ every: 1, unit: 'hours', nextRunAt: iso('2026-03-10T10:30:00Z') }, null, NOW);
  assert.equal(past.nextRunAt, iso('2026-03-10T12:30:00Z'));
});

test('cleanRecurrence treats a null first run as not chosen', () => {
  const rec = cleanRecurrence({ every: 1, unit: 'hours', nextRunAt: null }, null, NOW);
  assert.equal(rec.nextRunAt, iso('2026-03-10T13:00:00Z'));
});

test('cleanRecurrence leaves an unchanged schedule alone, even if it is due', () => {
  const previous = { every: 1, unit: 'hours', nextRunAt: iso('2026-03-10T11:00:00Z'), lastError: 'notReady' };
  const same = cleanRecurrence({ every: 1, unit: 'hours', nextRunAt: previous.nextRunAt }, previous, NOW);
  assert.equal(same, previous);
  assert.equal(isDue(same, NOW), true);
});

test('cleanRecurrence turns off with no or invalid input', () => {
  assert.equal(cleanRecurrence(null, null, NOW), null);
  assert.equal(cleanRecurrence({ every: 0, unit: 'hours' }, null, NOW), null);
  assert.equal(cleanRecurrence({ every: 1000, unit: 'hours' }, null, NOW), null);
  assert.equal(cleanRecurrence({ every: 'x', unit: 'hours' }, null, NOW), null);
  assert.equal(cleanRecurrence({ every: 1, unit: 'seconds' }, null, NOW), null);
});

test('cleanRecurrence keeps the last run and drops an old error', () => {
  const previous = { lastRunAt: 'yesterday', lastError: 'notReady', retryAt: iso('2026-03-10T12:05:00Z') };
  const rec = cleanRecurrence({ every: 1, unit: 'hours' }, previous, NOW);
  assert.equal(rec.lastRunAt, 'yesterday');
  assert.equal(rec.lastError, undefined);
  assert.equal(rec.retryAt, undefined);
});

test('isDue is true from the scheduled time on', () => {
  const rec = { nextRunAt: iso('2026-03-10T12:00:00Z') };
  assert.equal(isDue(rec, NOW - 1), false);
  assert.equal(isDue(rec, NOW), true);
  assert.equal(isDue({ nextRunAt: 'garbage' }, NOW), false);
});

test('a failure retries soon, without moving the schedule', () => {
  const rec = { every: 1, unit: 'days', nextRunAt: iso('2026-03-10T09:00:00Z') };
  const failed = afterFailure(rec, NOW, 'notReady');
  assert.equal(failed.lastError, 'notReady');
  assert.equal(failed.retryAt, iso('2026-03-10T12:10:00Z'));
  assert.equal(failed.nextRunAt, rec.nextRunAt);
  assert.equal(isDue(failed, NOW + 1000), false);
  assert.equal(isDue(failed, NOW + 10 * 60 * 1000), true);
});

test('a retry never goes past the next scheduled run', () => {
  const rec = { every: 1, unit: 'minutes', nextRunAt: iso('2026-03-10T12:00:00Z') };
  assert.equal(afterFailure(rec, NOW, 'notReady').retryAt, iso('2026-03-10T12:01:00Z'));
});

test('a success after a failure goes back to the original grid', () => {
  const failed = afterFailure({ every: 1, unit: 'days', nextRunAt: iso('2026-03-10T09:00:00Z') }, NOW, 'notReady');
  const ok = afterSuccess(failed, NOW + 600000);
  assert.equal(ok.nextRunAt, iso('2026-03-11T09:00:00Z'));
  assert.equal(ok.lastRunAt, iso('2026-03-10T12:10:00Z'));
  assert.equal(ok.lastError, undefined);
  assert.equal(ok.retryAt, undefined);
});

test('resuming does not count the time it was stopped', () => {
  const rec = { every: 1, unit: 'hours', nextRunAt: iso('2026-03-01T09:30:00Z'), retryAt: iso('2026-03-01T09:40:00Z'), lastError: 'left' };
  const back = resumed(rec, NOW);
  assert.equal(back.nextRunAt, iso('2026-03-10T12:30:00Z'));
  assert.equal(back.retryAt, undefined);
  assert.equal(back.lastError, undefined);
  assert.equal(isDue(back, NOW), false);
});
