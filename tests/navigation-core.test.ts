import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createTrip, decodePolyline, distance, encodePolyline, locate, offRouteCheck, progressAt, simulate, VoiceQueue,
} from '../src/navigation-core.ts';
import type { LonLat, OsrmRoute } from '../src/navigation-core.ts';

// A small Calgary route: 400 m north on Centre Street, then right for 300 m on 9 Avenue.
const corner: LonLat = [-114.0630, 51.0450];
const north: LonLat[] = [[-114.0630, 51.0414], [-114.0630, 51.0432], corner];
const east: LonLat[] = [corner, [-114.0600, 51.0450], [-114.0587, 51.0450]];
const end = east.at(-1)!;

const route: OsrmRoute = {
  distance: 700,
  duration: 90,
  legs: [{
    distance: 700,
    duration: 90,
    steps: [
      {
        geometry: encodePolyline(north), name: 'Centre Street', distance: 400, duration: 50,
        maneuver: { type: 'depart', modifier: 'straight', location: north[0], instruction: 'Drive north on Centre Street.' },
        voiceInstructions: [
          { distanceAlongGeometry: 400, announcement: 'Drive north on Centre Street. Then, in 400 meters, turn right onto 9 Avenue.' },
          { distanceAlongGeometry: 150, announcement: 'In 150 meters, turn right onto 9 Avenue.' },
          { distanceAlongGeometry: 30, announcement: 'Turn right onto 9 Avenue.' },
        ],
        bannerInstructions: [
          { distanceAlongGeometry: 400, primary: { text: '9 Avenue', type: 'turn', modifier: 'right' } },
        ],
      },
      {
        geometry: encodePolyline(east), name: '9 Avenue', distance: 300, duration: 40,
        maneuver: { type: 'turn', modifier: 'right', location: corner, instruction: 'Turn right onto 9 Avenue.' },
        voiceInstructions: [{ distanceAlongGeometry: 50, announcement: 'You have arrived at your destination.' }],
        bannerInstructions: [{ distanceAlongGeometry: 300, primary: { text: 'You have arrived', type: 'arrive' } }],
      },
      {
        geometry: encodePolyline([end, end]), name: '9 Avenue', distance: 0, duration: 0,
        maneuver: { type: 'arrive', location: end, instruction: 'You have arrived at your destination.' },
      },
    ],
  }],
};

test('polyline6 round-trips', () => {
  const points: LonLat[] = [[-114.07123, 51.04567], [-113.9, 51.1], [-114.62, 50.66]];
  const decoded = decodePolyline(encodePolyline(points));
  decoded.forEach((point, index) => {
    assert.ok(Math.abs(point[0] - points[index][0]) < 1e-6);
    assert.ok(Math.abs(point[1] - points[index][1]) < 1e-6);
  });
});

test('builds a trip with cumulative step offsets', () => {
  const trip = createTrip(route);
  assert.equal(trip.steps.length, 3);
  assert.ok(Math.abs(trip.steps[0].length - 400) < 5, 'first step is about 400 m');
  assert.equal(trip.steps[1].start, trip.steps[0].length);
  assert.ok(Math.abs(trip.length - 700) < 20, 'geometry length is about 700 m, got ' + trip.length);
});

test('snaps a fix beside the road and reports the next maneuver', () => {
  const trip = createTrip(route);
  const fix: LonLat = [-114.0632, 51.0432];
  const position = locate(trip, fix);
  assert.equal(position.stepIndex, 0);
  assert.ok(position.offRoute < 20);
  assert.ok(Math.abs(position.bearing) < 1 || Math.abs(position.bearing - 360) < 1, 'heading north');
  const progress = progressAt(trip, position);
  assert.ok(Math.abs(progress.distanceToManeuver - distance([-114.063, 51.0432], corner)) < 5);
  assert.equal(progress.instruction.modifier, 'right');
  assert.equal(progress.instruction.text, '9 Avenue');
  assert.equal(progress.arrived, false);
});

test('speaks each announcement once, skipping ones already passed', () => {
  const trip = createTrip(route);
  const voice = new VoiceQueue();
  assert.match(voice.due(trip, 0, 400)!.announcement, /^Drive north/);
  assert.equal(voice.due(trip, 0, 380), undefined);
  assert.match(voice.due(trip, 0, 140)!.announcement, /^In 150 meters/);
  assert.equal(voice.due(trip, 0, 100), undefined);
  // Jumping straight to the corner only reads the nearest instruction.
  const late = new VoiceQueue();
  assert.equal(late.due(trip, 0, 20)!.announcement, 'Turn right onto 9 Avenue.');
  assert.equal(late.due(trip, 0, 10), undefined);
});

test('detects arrival and leaving the route', () => {
  const trip = createTrip(route);
  const arrived = progressAt(trip, locate(trip, end));
  assert.equal(arrived.arrived, true);
  let strikes = 0;
  for (let index = 0; index < 2; index++) strikes = offRouteCheck(strikes, 80, 10, 40).strikes;
  assert.equal(offRouteCheck(strikes, 80, 10, 40).offRoute, true);
  assert.equal(offRouteCheck(strikes, 30, 10, 40).offRoute, false);
});

test('does not jump back to an earlier pass of the same road', () => {
  const back: LonLat[] = [[-114.0587, 51.0450], [-114.0630, 51.04502]];
  const trip = createTrip({
    ...route,
    legs: [{ ...route.legs[0], steps: [route.legs[0].steps[0], route.legs[0].steps[1],
      { ...route.legs[0].steps[1], geometry: encodePolyline(back), maneuver: { type: 'turn', modifier: 'uturn', location: end } }] }],
  });
  const position = locate(trip, [-114.0605, 51.0450], trip.steps[2].start + 100);
  assert.equal(position.stepIndex, 2);
});

test('simulation walks the whole route', () => {
  const trip = createTrip(route);
  const points = [...simulate(trip, 25)];
  assert.ok(points.length > 20);
  assert.deepEqual(points.at(-1)!.point, end);
});

test('a simulated drive reads every instruction in order and arrives', () => {
  const trip = createTrip(route);
  const voice = new VoiceQueue();
  const heard: string[] = [];
  let along = 0;
  let arrived = false;
  for (const { point } of simulate(trip, 14)) {
    const position = locate(trip, point, along);
    along = Math.max(along, position.along);
    const progress = progressAt(trip, { ...position, along });
    const due = voice.due(trip, progress.stepIndex, progress.distanceToManeuver);
    if (due) heard.push(due.announcement);
    if (progress.arrived) { arrived = true; break; }
  }
  assert.equal(arrived, true);
  assert.deepEqual(heard, [
    'Drive north on Centre Street. Then, in 400 meters, turn right onto 9 Avenue.',
    'In 150 meters, turn right onto 9 Avenue.',
    'Turn right onto 9 Avenue.',
    'You have arrived at your destination.',
  ]);
});
