import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const { readList, writeList } = await import(pathToFileURL(join(process.argv[2], 'reading.mjs')));
const rows = [
  { title: 'Café, vol. 2', note: 'Read "again"\nsoon' },
  { title: '雪', note: '' }
];
const canonical = 'title,note\n"Café, vol. 2","Read ""again""\nsoon"\n"雪",""\n';

test('export produces the specified CSV bytes', () => {
  assert.equal(writeList(rows), canonical);
  assert.equal(writeList([]), 'title,note\n');
});

test('import handles multiline quotes and Unicode independently of the exporter', () => {
  assert.deepEqual(readList(canonical), rows);
  assert.deepEqual(readList('title,note'), []);
});

test('CRLF rows with mixed quoting and no final newline survive a round trip', () => {
  const expected = [{ title: 'Sky', note: '' }, { title: 'Waves', note: 'one, two' }];
  assert.deepEqual(readList('title,note\r\nSky,\r\nWaves,"one, two"'), expected);
  assert.deepEqual(readList(writeList(expected)), expected);
});

test('malformed headers and damaged late records fail the entire import', () => {
  assert.throws(() => readList('note,title\nA,B'));
  for (const broken of ['A', 'A,B,C', 'A,"missing', 'A,"B"trailing', 'X"Y,Z']) {
    assert.throws(() => readList('title,note\nGood,row\n' + broken));
  }
});
