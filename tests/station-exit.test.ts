import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LonLat } from '../src/navigation-core.ts';
import { exitWords, walksFromStation } from '../src/station-exit.ts';

// Along a street: about 110 m between each pair of points.
const walk: LonLat[] = [[10, 50], [10, 50.001], [10, 50.002], [10, 50.006]];

test('the exit the walk goes through is named by number, or else by name', () => {
  assert.equal(exitWords(walk, [{ point: [10.00002, 50.001], ref: 'B4', name: 'North' }]), 'Leave the station by exit B4');
  assert.equal(exitWords(walk, [{ point: [10, 50.0015], name: 'North Entrance' }]), 'Leave the station by North Entrance');
});

test('nothing is said when the walk passes no exit, two exits, or one far from the station', () => {
  assert.equal(exitWords(walk, []), undefined);
  assert.equal(exitWords(walk, [{ point: [10.0003, 50.001], ref: 'A' }]), undefined);
  assert.equal(exitWords(walk, [{ point: [10, 50.001], ref: 'A' }, { point: [10, 50.002], ref: 'B' }]), undefined);
  assert.equal(exitWords(walk, [{ point: [10, 50.005], ref: 'A' }]), undefined);
  assert.equal(exitWords(walk.slice(0, 1), [{ point: [10, 50], ref: 'A' }]), undefined);
});

test('only a walk that ends a trip after rail counts', () => {
  assert.equal(walksFromStation([{ mode: 'WALK' }, { mode: 'SUBWAY' }, { mode: 'WALK' }]), true);
  assert.equal(walksFromStation([{ mode: 'REGIONAL_RAIL' }, { mode: 'WALK' }]), true);
  assert.equal(walksFromStation([{ mode: 'BUS' }, { mode: 'WALK' }]), false);
  assert.equal(walksFromStation([{ mode: 'SUBWAY' }]), false);
  assert.equal(walksFromStation([{ mode: 'WALK' }]), false);
});
