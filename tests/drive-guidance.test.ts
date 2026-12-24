import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { driveStatus, laneAdvice, laneArrow, laneDrawing, lanesAhead, LaneVoice, shownSpeed, speedLimitAt } from '../src/drive-guidance.ts';
import type { Lane } from '../src/drive-guidance.ts';
import { createTrip, VoiceQueue } from '../src/navigation-core.ts';
import type { OsrmRoute } from '../src/navigation-core.ts';

// Recorded from Valhalla 3.9.3 on a made-up town. DriveGuidanceTest.kt and DriveGuidanceTests.swift check the same routes.
const fixture = new URL('../server/crates/wayline-routing/tests/fixtures/navigation-lanes.json', import.meta.url);
const [town, exit, motorway] = (JSON.parse(readFileSync(fixture, 'utf8')) as { routes: OsrmRoute[] }).routes;

const lanes = (usable: string): Lane[] => [...usable].map((lane) => ({ directions: ['straight'], usable: lane === 'x' }));

test('the lanes before a turn come up close to it, with the arrow to follow', () => {
  const [main, mill, harbour] = createTrip(town).steps.map(({ step }) => step);
  assert.deepEqual(lanesAhead(main, 850), []);
  assert.deepEqual(lanesAhead(main, 400), [
    { directions: ['left'], usable: false, follow: undefined },
    { directions: ['straight'], usable: false, follow: undefined },
    { directions: ['straight'], usable: false, follow: undefined },
    { directions: ['straight', 'right'], usable: true, follow: 'right' },
  ]);
  assert.deepEqual(lanesAhead(mill, 100).map(({ usable }) => usable), [true, true, false]);
  assert.deepEqual(lanesAhead(harbour, 100), [], 'a road without lanes in OpenStreetMap shows none');
});

test('lane advice is short, and left out where it would not help', () => {
  assert.equal(laneAdvice(lanes('---x')), 'Use the right lane');
  assert.equal(laneAdvice(lanes('xx-')), 'Use the left two lanes');
  assert.equal(laneAdvice(lanes('-xxx')), 'Use the right three lanes');
  assert.equal(laneAdvice(lanes('-x-')), 'Use the middle lane');
  assert.equal(laneAdvice(lanes('-xx-')), 'Use the middle two lanes');
  assert.equal(laneAdvice(lanes('-x---')), 'Use the second lane from the left');
  assert.equal(laneAdvice(lanes('--x-')), 'Use the second lane from the right');
  for (const usable of ['', 'x', 'xxx', '---', 'x-x', '-xx---']) assert.equal(laneAdvice(lanes(usable)), undefined, usable);
});

test('the lane is said once before a turn, and not with the words that open a step', () => {
  const trip = createTrip(town);
  const voice = new VoiceQueue();
  const laneVoice = new LaneVoice();
  const said = (step: number, distance: number) => {
    const due = voice.due(trip, step, distance);
    return due && laneVoice.words(trip, step, due);
  };
  assert.equal(said(0, 900), 'Drive east on Main Street.');
  assert.equal(said(0, 480), 'In 500 meters, Turn right onto Mill Lane. Use the right lane.');
  assert.equal(said(0, 130), 'Turn right onto Mill Lane.');
  assert.equal(said(1, 260), 'In 300 meters, Turn left onto Harbour Road. Use the left two lanes.');
  assert.equal(said(2, 120), 'You have arrived at your destination.');
});

test('the speed limit follows the road, and is hidden where there is none to show', () => {
  const trip = createTrip(town);
  const at = (step: number, metres: number) => speedLimitAt(trip, step, trip.steps[step].start + metres);
  assert.deepEqual(at(0, 10), { value: 50, unit: 'km/h', square: false });
  assert.equal(at(1, 10)?.value, 30);
  assert.equal(at(2, 10)?.value, 48);
  assert.equal(at(2, 900), undefined, 'nobody has mapped a limit here');
  assert.equal(at(3, 0), undefined);
  const coast = createTrip(motorway);
  assert.equal(speedLimitAt(coast, 0, 100)?.value, 60);
  assert.equal(speedLimitAt(coast, 0, 600)?.value, 100);
  assert.equal(speedLimitAt(coast, 0, 1500), undefined, 'a motorway without a limit');
});

test('limits and speeds use the units of the country the road is in', () => {
  const trip = createTrip(exit);
  assert.deepEqual(speedLimitAt(trip, 0, 600), { value: 62, unit: 'mph', square: true });
  assert.equal(shownSpeed(13.9, 'km/h'), 50);
  assert.equal(shownSpeed(13.4112, 'mph'), 30);
  assert.equal(shownSpeed(-1, 'km/h'), 0);
});

test('the speed warns only above the limit, and stays when the car leaves the route', () => {
  const trip = createTrip(town);
  const place = { stepIndex: 0, along: 600, distanceToManeuver: 300 };
  const at = (speed: number | undefined, onRoute = true) => driveStatus(trip, place, speed, onRoute);
  assert.deepEqual([at(13.9).speed, at(13.9).over], [50, false]);
  assert.deepEqual([at(14.2).speed, at(14.2).over], [51, true]);
  assert.equal(at(14.2).lanes.length, 4);
  assert.deepEqual(at(14.2, false), { lanes: [], limit: undefined, speed: 51, unit: 'km/h', over: false });
  assert.deepEqual([at(undefined).speed, at(undefined).limit?.value], [undefined, 50]);
});

test('limits that do not match the road are left out', () => {
  const [leg] = town.legs;
  const short = { ...town, legs: [{ ...leg, annotation: { maxspeed: leg.annotation!.maxspeed!.slice(1) } }] };
  assert.equal(speedLimitAt(createTrip(short), 0, 10), undefined);
  assert.equal(speedLimitAt(createTrip({ ...town, legs: [{ ...leg, annotation: undefined }] }), 0, 10), undefined);
});

test('left arrows mirror right ones, and an unmarked lane is a plain line', () => {
  assert.deepEqual(laneArrow('left').line.at(-1), [3, 15]);
  assert.deepEqual(laneArrow('sharp left').line.at(-1), [4, 18]);
  assert.deepEqual(laneArrow('none').head, []);
});

test('the arrow to follow is drawn over the others, in the middle of its lane', () => {
  const both = laneDrawing({ directions: ['right', 'straight'], usable: true, follow: 'right' });
  assert.deepEqual(both.arrows.map(({ dim }) => dim), [true, false]);
  assert.deepEqual(both.arrows[1].line, laneArrow('right').line);
  assert.equal(both.shift, -2.5);
  assert.equal(laneDrawing({ directions: [], usable: false }).shift, 0);
  assert.equal(laneDrawing({ directions: ['left'], usable: false }).shift, 4.5);
});
