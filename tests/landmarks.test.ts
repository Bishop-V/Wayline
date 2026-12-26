import assert from 'node:assert/strict';
import { test } from 'node:test';
import { landmarkWords, turnLandmark, withLandmark } from '../src/landmarks.ts';
import type { NamedSpot } from '../src/landmarks.ts';
import { createTrip, encodePolyline } from '../src/navigation-core.ts';
import type { LonLat, OsrmRoute } from '../src/navigation-core.ts';

/** North about 890 m up a street, then left. A degree of latitude is about 111 km. */
function route(modifier = 'left', type = 'turn'): OsrmRoute {
  const start: LonLat = [10, 50];
  const corner: LonLat = [10, 50.008];
  const end: LonLat = [9.99, 50.008];
  const step = (points: LonLat[], maneuver: object) => ({ geometry: encodePolyline(points), maneuver, distance: 0, duration: 0 });
  return {
    distance: 0, duration: 0,
    legs: [{ distance: 0, duration: 0, steps: [
      step([start, corner], { type: 'depart', location: start }),
      step([corner, end], { type, modifier, location: corner }),
      step([end, end], { type: 'arrive', location: end }),
    ] }],
  } as OsrmRoute;
}
const trip = createTrip(route());
const atCorner: LonLat = [10.0001, 50.008];
const earlier: LonLat = [10, 50.006];
const farBack: LonLat = [10, 50.001];
const place = (name: string, point: LonLat = atCorner, kind = 'fuel'): NamedSpot => ({ name, point, kind });

test('a single set of lights at the turn names it', () => {
  assert.deepEqual(turnLandmark(trip, 0, [atCorner], []), { kind: 'lights' });
  assert.deepEqual(turnLandmark(trip, 0, [atCorner, farBack, [10.002, 50.006]], []), { kind: 'lights' });
});

test('lights shortly before the turn make "at the lights" ambiguous', () => {
  assert.equal(turnLandmark(trip, 0, [atCorner, earlier], []), undefined);
  assert.equal(turnLandmark(trip, 0, [earlier], []), undefined);
  assert.deepEqual(turnLandmark(trip, 0, [atCorner, earlier], [place('Example Fuel')]), { kind: 'place', name: 'Example Fuel' });
});

test('a place is used only when one signed name is on the corner', () => {
  assert.deepEqual(turnLandmark(trip, 0, [], [place('Example Fuel')]), { kind: 'place', name: 'Example Fuel' });
  assert.equal(turnLandmark(trip, 0, [], [place('Example Fuel'), place('Example Market', [9.9999, 50.008], 'supermarket')]), undefined);
  assert.equal(turnLandmark(trip, 0, [], [place('Example Fuel'), place('Example Fuel', earlier)]), undefined);
  assert.equal(turnLandmark(trip, 0, [], [place('Example Office', atCorner, 'office'), place('Example Fuel', earlier)]), undefined);
});

test('only turns to a side get a landmark', () => {
  for (const [modifier, type] of [['straight', 'continue'], ['slight left', 'turn'], ['left', 'roundabout'], ['left', 'off ramp']]) {
    assert.equal(turnLandmark(createTrip(route(modifier, type)), 0, [atCorner], []), undefined);
  }
  assert.equal(turnLandmark(trip, 1, [atCorner], []), undefined);
});

test('spoken directions take the landmark after the turn they are about', () => {
  const lights = { kind: 'lights' } as const;
  assert.equal(landmarkWords(lights), 'at the lights');
  assert.equal(withLandmark('In 300 meters, turn left onto Main Street.', 'left', lights),
    'In 300 meters, turn left at the lights onto Main Street.');
  assert.equal(withLandmark('Make a sharp right.', 'sharp right', { kind: 'place', name: 'Example Fuel' }),
    'Make a sharp right at Example Fuel.');
  assert.equal(withLandmark('Turn right. Then turn left.', 'left', lights), 'Turn right. Then turn left.');
  assert.equal(withLandmark('Tournez à gauche.', 'left', lights), 'Tournez à gauche.');
  assert.equal(withLandmark('Turn left.', 'left', undefined), 'Turn left.');
});
