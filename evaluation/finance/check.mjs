import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const { total } = await import(pathToFileURL(join(process.argv[2], 'ledger.mjs')));

test('empty, zero and cancelling balances normalize correctly', () => {
  assert.equal(total([]), '0.00');
  assert.equal(total(['-0.00', '02.05', '-2.05']), '0.00');
});

test('signed amounts keep both fractional digits', () => {
  assert.equal(total(['0.25', '0.05', '-2.31']), '-2.01');
  assert.equal(total(['009.99', '0.01']), '10.00');
});

test('one cent survives large cancellation and carries beyond the input width', () => {
  assert.equal(total(['9999999999999999.99', '-9999999999999999.98']), '0.01');
  assert.equal(total(['9999999999999999.99', '0.01']), '10000000000000000.00');
});

test('malformed or non-string entries invalidate the entire ledger', () => {
  assert.throws(() => total('5.00'));
  for (const invalid of [null, 2, ' 2.00', '.45', '1.2', '1.005', '1e2', '10000000000000000.00']) {
    assert.throws(() => total(['1.00', invalid, '0.01']));
  }
});
