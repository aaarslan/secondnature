import assert from 'node:assert/strict';
import test from 'node:test';
import { visibleNotes } from './notes.mjs';

const notes = [
  { title: 'Green tea', pinned: false },
  { title: 'Bike ride', pinned: true }
];

test('search trims and ignores case', () => {
  assert.deepEqual(visibleNotes(notes, { query: ' GREEN ' }), [notes[0]]);
});

test('view pinned notes without a query', () => {
  assert.deepEqual(visibleNotes(notes, { pinnedOnly: true }), [notes[1]]);
});
