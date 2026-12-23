import assert from 'node:assert/strict';
import test from 'node:test';
import { labelSpots, placeLabels } from '../src/route-badges.ts';

type Point = [number, number];
// A line across Wellington, and one through its hills.
const track: Point[] = [[174.7, -41.3], [174.75, -41.3], [174.8, -41.3]];
const hills: Point[] = [[174.7, -41.3], [174.72, -41.25], [174.78, -41.25], [174.8, -41.3]];

test('departures along the same line share one label, the chosen one', () => {
  assert.deepEqual(labelSpots([[track], [track], [track], [track]], 2).map(({ index }) => index), [2]);
});

test('a route with a way of its own keeps its label, on that part', () => {
  const shared: Point[] = [[174.6, -41.3], [174.7, -41.3]];
  const spots = labelSpots([[shared, track], [shared, hills]], 0);
  assert.deepEqual(spots.map(({ index }) => index), [0, 1]);
  assert.ok(spots.every(({ points }) => points[0][0] > 174.7), 'both labels start past the shared part');
  assert.ok(spots[1].points[0][1] > -41.3, 'the second is in the hills');
});

test('a route that only differs by a short walk shares the label', () => {
  const walk: Point[] = [[174.8, -41.3], [174.802, -41.301]];
  assert.equal(labelSpots([[track], [track, walk]]).length, 1);
});

test('routes with nothing to draw get no label', () => {
  assert.deepEqual(labelSpots([[], [track]]).map(({ index }) => index), [1]);
  assert.deepEqual(labelSpots([]), []);
});

test('labels move along their route to keep clear of each other, and hide when there is no room', () => {
  const size = { width: 60, height: 30 };
  const project = ([x, y]: Point) => ({ x, y });
  const places = placeLabels([
    { points: [[100, 100]], size },
    { points: [[120, 110], [120, 200]], size },
    { points: [[90, 95], [130, 190]], size },
  ], project);
  assert.deepEqual(places, [[100, 100], [120, 200], undefined]);
});
