import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import type { JsonElement } from '../src/editor/osm-graph.ts';

let server: ViteDevServer;
let arrival: typeof import('../src/arrival.ts');

before(async () => {
  server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  arrival = await server.ssrLoadModule('/src/arrival.ts');
});

after(async () => {
  await server.close();
});

function squareBuildingNodes(baseId: number, [lon, lat]: [number, number], half = 0.0002): JsonElement[] {
  return [
    { type: 'node', id: baseId, lon: lon - half, lat: lat - half, tags: { entrance: 'main' } },
    { type: 'node', id: baseId + 1, lon: lon + half, lat: lat - half },
    { type: 'node', id: baseId + 2, lon: lon + half, lat: lat + half, tags: { entrance: 'yes', ref: 'North door' } },
    { type: 'node', id: baseId + 3, lon: lon - half, lat: lat + half },
    { type: 'node', id: baseId + 4, lon: lon - half, lat: lat - half + 0.00005, tags: { entrance: 'emergency' } },
  ];
}

test('extractArrivalGuidance outlines building and prioritizes main entrance in any city', () => {
  const destination: [number, number] = [139.7671, 35.6812]; // Tokyo
  const elements: JsonElement[] = [
    ...squareBuildingNodes(10, destination),
    { type: 'way', id: 100, nodes: [10, 11, 12, 13, 14, 10], tags: { building: 'commercial' } },
    { type: 'node', id: 20, lon: destination[0] + 0.001, lat: destination[1], tags: { amenity: 'parking', access: 'yes', name: 'East Lot' } },
    { type: 'node', id: 21, lon: destination[0] + 0.0004, lat: destination[1], tags: { amenity: 'parking', access: 'private' } },
  ];

  const walking = arrival.extractArrivalGuidance(elements, destination, { includeParking: false });
  assert.ok(arrival.hasArrivalData(walking));
  assert.ok(walking.building && walking.building.length >= 4);
  assert.equal(walking.entrances.length, 2); // excludes entrance=emergency
  assert.equal(walking.entrances[0].kind, 'main');
  assert.equal(walking.entrances[1].kind, 'secondary');
  assert.equal(walking.parking.length, 0);
  assert.deepEqual(arrival.bestWalkTarget(walking, destination), walking.entrances[0].point);

  const driving = arrival.extractArrivalGuidance(elements, destination, { includeParking: true });
  assert.ok(arrival.hasArrivalData(driving));
  assert.equal(driving.parking.length, 1);
  assert.equal(driving.parking[0].name, 'East Lot');
});

test('walking directions end at a door visitors can use, not the nearer staff door', () => {
  const destination: [number, number] = [-114.07, 51.05];
  const door = (id: number, metresEast: number, tags: Record<string, string>): JsonElement =>
    ({ type: 'node', id, lon: destination[0] + metresEast / 70_000, lat: destination[1], tags: { entrance: 'yes', ...tags } });
  const guide = (...doors: JsonElement[]) => arrival.extractArrivalGuidance(doors, destination, { includeParking: false });

  const both = guide(door(1, 3, { access: 'private' }), door(2, 12, {}), door(3, 1, { access: 'no' }));
  assert.equal(both?.entrances.length, 2);
  assert.deepEqual(arrival.bestWalkTarget(both, destination), both!.entrances[0].point);
  assert.equal(both!.entrances[0].access, undefined);

  assert.deepEqual(arrival.bestWalkTarget(guide(door(1, 3, { access: 'private' })), destination), destination);
  const home = guide(door(1, 3, { access: 'private', entrance: 'main' }));
  assert.deepEqual(arrival.bestWalkTarget(home, destination), home!.entrances[0].point);
});

test('extractArrivalGuidance returns undefined when neither entrance nor public parking exists', () => {
  const destination: [number, number] = [2.3522, 48.8566]; // Paris
  const elements: JsonElement[] = [
    { type: 'node', id: 1, lon: destination[0] - 0.0001, lat: destination[1] - 0.0001 },
    { type: 'node', id: 2, lon: destination[0] + 0.0001, lat: destination[1] - 0.0001 },
    { type: 'node', id: 3, lon: destination[0] + 0.0001, lat: destination[1] + 0.0001 },
    { type: 'node', id: 4, lon: destination[0] - 0.0001, lat: destination[1] + 0.0001 },
    { type: 'way', id: 50, nodes: [1, 2, 3, 4, 1], tags: { building: 'yes' } },
    { type: 'node', id: 60, lon: destination[0] + 0.004, lat: destination[1], tags: { amenity: 'parking', access: 'yes' } }, // > 250 m
  ];

  const none = arrival.extractArrivalGuidance(elements, destination, { includeParking: true });
  assert.equal(none, undefined);
  assert.equal(arrival.hasArrivalData(none), false);
});

test('arrival details stay once shown, when the distance wavers at the edge of the approach', () => {
  const edge = arrival.arrivalApproachMetres;
  assert.ok(!arrival.nearArrival(edge + 1, false));
  assert.ok(arrival.nearArrival(edge, false));
  assert.ok(arrival.nearArrival(edge + 50, true));
  assert.ok(!arrival.nearArrival(edge + 101, true));
});
