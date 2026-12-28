import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatRoundedDistance } from '../src/distance-units.ts';
import {
  buildRouteLine, distanceMetres, formatAheadLabel, formatDetourLabel, rankPlacesAlongRoute,
  routeSearchChips, routeSearchChipsForMode,
} from '../src/route-search-core.ts';
import type { RoutePlaceLike, RoutePoint } from '../src/route-search-core.ts';

// Move east/north by approximate metres from an anchor coordinate (works at any latitude).
function offsetPoint([lon, lat]: RoutePoint, eastMetres: number, northMetres: number): RoutePoint {
  const latDelta = northMetres / 111_195;
  const lonDelta = eastMetres / (111_195 * Math.cos(lat * Math.PI / 180));
  return [lon + lonDelta, lat + latDelta];
}

const station = (id: string, name: string, point: RoutePoint, kind = 'fuel'): RoutePlaceLike => ({ id, name, point, kind });

test('on a 25 km route, Fuel stations are listed near the route, nearest-detour first', () => {
  // 25 km east-west route starting near Vancouver, BC.
  const start: RoutePoint = [-123.12, 49.28];
  const route = Array.from({ length: 26 }, (_, km) => offsetPoint(start, km * 1000, 0));
  assert.ok(distanceMetres(route[0], route.at(-1)!) > 24_500);

  const places: RoutePlaceLike[] = [
    station('far-off', 'Far Highway Fuel', offsetPoint(start, 10_000, 8_000)),
    station('detour-1200', 'Side Road Fuel', offsetPoint(start, 15_000, 1_200)),
    station('detour-120', 'Exit Ramp Fuel', offsetPoint(start, 18_000, -120)),
    station('detour-500', 'Crossroad Fuel', offsetPoint(start, 6_000, 500)),
  ];

  const matches = rankPlacesAlongRoute(places, route);
  assert.deepEqual(matches.map((match) => match.place.id), ['detour-120', 'detour-500', 'detour-1200']);
  assert.ok(matches[0].detourMetres < matches[1].detourMetres);
  assert.ok(matches[1].detourMetres < matches[2].detourMetres);
});

test('during navigation, places behind the current position are excluded', () => {
  // 24 km north-south route near London, UK.
  const start: RoutePoint = [-0.1276, 51.5072];
  const route = Array.from({ length: 25 }, (_, km) => offsetPoint(start, 0, km * 1000));

  const places: RoutePlaceLike[] = [
    station('behind-far', 'Early Fuel', offsetPoint(start, 40, 2_000)),
    station('behind-just', 'Just Passed Fuel', offsetPoint(start, 30, 9_800)),
    station('ahead-near', 'Ahead Wide Detour Fuel', offsetPoint(start, 900, 12_000)),
    station('ahead-on-road', 'Ahead Roadside Fuel', offsetPoint(start, 60, 19_000)),
  ];

  const matches = rankPlacesAlongRoute(places, route, { fromAlong: 10_000 });
  assert.deepEqual(matches.map((match) => match.place.id), ['ahead-on-road', 'ahead-near']);
  assert.ok(matches.every((match) => match.along > 10_000));
  assert.ok(matches[0].ahead > 8_500 && matches[0].ahead < 9_500);
  assert.ok(matches[1].ahead > 1_500 && matches[1].ahead < 2_500);
});

test('after a sharp turn during navigation, places on the already-driven leg are excluded', () => {
  // Go 5 km north, then turn 90 degrees east for 15 km (near Tokyo).
  const start: RoutePoint = [139.6917, 35.6895];
  const corner = offsetPoint(start, 0, 5_000);
  const end = offsetPoint(corner, 15_000, 0);
  const route: RoutePoint[] = [start, corner, end];

  const places: RoutePlaceLike[] = [
    // Sat 15 m east of the northbound leg, 250 m before the corner (already driven past).
    station('passed-before-turn', 'Before Corner Fuel', offsetPoint(start, 15, 4_750)),
    // Sits 80 m off the eastbound leg, 3 km past the corner (ahead).
    station('after-turn', 'Eastbound Fuel', offsetPoint(corner, 3_000, 80)),
  ];

  const matches = rankPlacesAlongRoute(places, route, { fromAlong: 5_000 });
  assert.deepEqual(matches.map((match) => match.place.id), ['after-turn']);
});

test('multi-leg routes report the leg index for inserting stops in order', () => {
  const start: RoutePoint = [-73.5673, 45.5017];
  const mid = offsetPoint(start, 10_000, 0);
  const end = offsetPoint(mid, 10_000, 0);
  const line = buildRouteLine([[start, mid], [mid, end]]);

  const places: RoutePlaceLike[] = [
    station('leg0', 'First Leg Fuel', offsetPoint(start, 4_000, 100)),
    station('leg1', 'Second Leg Fuel', offsetPoint(mid, 6_000, 200)),
  ];

  const matches = rankPlacesAlongRoute(places, line.points, { legEndOffsets: line.legEndOffsets });
  assert.equal(matches.find((match) => match.place.id === 'leg0')?.legIndex, 0);
  assert.equal(matches.find((match) => match.place.id === 'leg1')?.legIndex, 1);
});

test('route search chips use Wayline words and Lucide icon names', () => {
  assert.deepEqual(routeSearchChips.map((chip) => chip.label), ['Fuel', 'EV charging', 'Hotels', 'Food', 'Coffee', 'Toilets']);
  assert.deepEqual(routeSearchChips.map((chip) => chip.icon), ['fuel', 'plug-zap', 'bed-double', 'utensils', 'coffee', 'toilet']);
  assert.deepEqual(routeSearchChipsForMode('CAR').map((chip) => chip.label), ['Fuel', 'EV charging', 'Hotels', 'Food', 'Coffee', 'Toilets']);
  assert.deepEqual(routeSearchChipsForMode('WALK').map((chip) => chip.label), ['Food', 'Coffee', 'Toilets']);
  assert.deepEqual(routeSearchChipsForMode('BIKE').map((chip) => chip.label), ['Food', 'Coffee', 'Toilets']);
});

test('detour and ahead labels format geometric and Valhalla-refined detours cleanly', () => {
  const metric = (metres: number) => formatRoundedDistance(metres, 'kilometers');
  assert.equal(formatDetourLabel({ offRouteMetres: 20, detourMetres: 40 }, metric), 'On route');
  assert.equal(formatDetourLabel({ offRouteMetres: 450, detourMetres: 900 }, metric), '+900 m detour');
  assert.equal(formatDetourLabel({ offRouteMetres: 450, detourMetres: 1200, detourSeconds: 180 }, metric), '+3 min · +1.2 km');
  assert.equal(formatDetourLabel({ offRouteMetres: 20, detourMetres: 30, detourSeconds: 20 }, metric), '+<1 min');
  assert.equal(formatAheadLabel(40, metric), 'Right ahead');
  assert.equal(formatAheadLabel(4_200, metric), '4.2 km ahead');
  assert.equal(formatAheadLabel(4_200, (metres) => formatRoundedDistance(metres, 'miles')), '2.6 mi ahead');
});
