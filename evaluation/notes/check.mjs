import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const { visibleNotes } = await import(pathToFileURL(join(process.argv[2], 'notes.mjs')));
const notes = Object.freeze([
  Object.freeze({ title: 'Zoo map', pinned: true }),
  Object.freeze({ title: 'Town map', pinned: false }),
  Object.freeze({ title: 'Food', pinned: true }),
  Object.freeze({ title: 'Bay map', pinned: true })
]);

test('combining both filters excludes both kinds of mismatch', () => {
  assert.deepEqual(visibleNotes(notes, { query: ' Map ', pinnedOnly: true }), [notes[0], notes[3]]);
});

test('a query with only unpinned matches has no pinned results', () => {
  assert.deepEqual(visibleNotes(notes, { query: 'Town', pinnedOnly: true }), []);
});

test('a query alone includes unpinned matches in input order', () => {
  assert.deepEqual(visibleNotes(notes, { query: ' mAP ' }), [notes[0], notes[1], notes[3]]);
});

test('default and whitespace-only queries preserve the original filter semantics', () => {
  assert.deepEqual(visibleNotes(notes), notes);
  assert.deepEqual(visibleNotes(notes, { query: ' ', pinnedOnly: true }), [notes[0], notes[2], notes[3]]);
});
