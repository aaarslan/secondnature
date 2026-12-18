import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const { createSchedule } = await import(pathToFileURL(join(process.argv[2], 'schedule.mjs')));

test('adjacent and day-boundary slots are accepted and listed in order', async () => {
  const schedule = createSchedule();
  for (const [start, end] of [[60, 100], [100, 1440], [0, 60]]) {
    assert.equal(await schedule.book(start, end), true);
  }
  assert.deepEqual(schedule.list(), [[0, 60], [60, 100], [100, 1440]]);
  assert.deepEqual(createSchedule().list(), []);
});

test('partial overlaps, containment and duplicates leave the first reservation intact', async () => {
  const schedule = createSchedule();
  assert.equal(await schedule.book(60, 120), true);
  const before = schedule.list();
  for (const [start, end] of [[10, 61], [119, 130], [70, 80], [0, 130], [60, 120]]) {
    assert.equal(await schedule.book(start, end), false);
  }
  assert.deepEqual(schedule.list(), [[60, 120]]);
  assert.equal(await schedule.book(120, 180), true);
  assert.deepEqual(before, [[60, 120]]);
});

test('invalid requests reject without reserving time', async () => {
  const schedule = createSchedule();
  for (const [start, end] of [[-1, 5], [0, 1441], [3, 3], [7, 2], [1, 2.5], ['1', 2]]) {
    await assert.rejects(schedule.book(start, end), RangeError);
  }
  assert.deepEqual(schedule.list(), []);
});

test('a burst of conflicting requests produces exactly one booking', async () => {
  const schedule = createSchedule();
  const results = await Promise.all(Array.from({ length: 8 }, () => schedule.book(10, 20)));
  assert.equal(results.filter(value => value === true).length, 1);
  assert.equal(results.filter(value => value === false).length, 7);
  assert.deepEqual(schedule.list(), [[10, 20]]);
});
