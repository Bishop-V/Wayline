import assert from 'node:assert/strict';
import { test } from 'node:test';
import { median, slower } from './zoom-times.mjs';

test('one slow round does not decide a time', () => {
  assert.equal(median([900, 5000, 1000]), 1000);
  assert.equal(median([1000, 2000]), 1500);
});

test('only a clear slowdown is called slower', () => {
  assert.ok(slower(2000, 2600));
  // Within a quarter, or too little to notice.
  assert.ok(!slower(4000, 4900));
  assert.ok(!slower(400, 700));
});
