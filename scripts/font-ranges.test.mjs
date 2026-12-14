import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fontRanges } from './font-ranges.mjs';

test('downloads the Latin Extended Additional glyph range', () => {
  assert.ok(fontRanges.includes('7680-7935'));
});
