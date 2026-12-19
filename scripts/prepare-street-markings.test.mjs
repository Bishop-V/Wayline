import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  NodeTable, arrowShape, countArms, drawnWidth, laneArrow, laneCentre, laneLayout, markingCells, oplWay,
  prepareStreetMarkings, wayMarkings, writeNodeIds,
} from './prepare-street-markings.mjs';

const metresPerDegree = 111_195;
// Streets in London and Bogotá, so the markings work on either side of the road and far from the default region.
const london = [-0.1, 51.5];
const east = (origin, metres) => [origin[0] + metres / (metresPerDegree * Math.cos(origin[1] * Math.PI / 180)), origin[1]];
const lengthOf = (line) => line.slice(1).reduce((sum, point, i) => {
  const [x0, y0] = line[i];
  const scale = Math.cos(y0 * Math.PI / 180);
  return sum + Math.hypot((point[0] - x0) * scale, point[1] - y0) * metresPerDegree;
}, 0);
const none = { junction: () => false, crossing: () => 0 };

test('lane counts come from lanes, the lanes in each direction and the turn lanes', () => {
  assert.deepEqual(laneLayout({ highway: 'primary', lanes: '4' }),
    { road: 'major', lanes: 4, forward: 2, backward: 2, both: 0, turns: { forward: undefined, backward: undefined } });
  assert.equal(laneLayout({ highway: 'secondary', oneway: 'yes', 'turn:lanes': 'left|through|through' }).forward, 3);
  const reversed = laneLayout({ highway: 'tertiary', oneway: '-1', lanes: '2', 'turn:lanes': 'left|through' });
  assert.deepEqual([reversed.forward, reversed.backward, reversed.turns.backward], [0, 2, ['left', 'through']]);
  const centreTurn = laneLayout({ highway: 'secondary', lanes: '5', 'lanes:forward': '2', 'lanes:both_ways': '1' });
  assert.deepEqual([centreTurn.forward, centreTurn.backward, centreTurn.both], [2, 2, 1]);
  assert.equal(laneLayout({ highway: 'motorway', lanes: '3' }).forward, 3);
  assert.equal(laneLayout({ highway: 'trunk', lanes: '2', oneway: 'yes' }).road, 'highway');
  assert.equal(laneLayout({ highway: 'service', lanes: '2' }), undefined);
  assert.equal(laneLayout({ highway: 'primary', lanes: '2', junction: 'roundabout' }), undefined);
  assert.equal(laneLayout({ highway: 'primary' }), undefined);
});

test('each turn lane gets the arrows its tag names', () => {
  assert.deepEqual(laneArrow('through;right'), ['through', 'right']);
  assert.deepEqual(laneArrow('slight_left'), ['left']);
  assert.deepEqual(laneArrow('none'), []);
  assert.deepEqual(laneArrow(''), []);
  // A plain arrow has a shaft and a head; a turn adds an arm and a head to one side.
  assert.equal(arrowShape(['through']).length, 2);
  assert.equal(arrowShape(['left', 'through', 'right']).length, 6);
});

test('lanes sit on the side of the road that traffic keeps to', () => {
  const road = { lanes: 4, both: 0 };
  // Driving on the right, the first lane each way is next to the middle of the road.
  assert.equal(laneCentre(road, 2, 0, 'right'), 0.25);
  assert.equal(laneCentre(road, 2, 1, 'right'), 0.75);
  // Driving on the left, the first lane is next to the left edge.
  assert.equal(laneCentre(road, 2, 0, 'left'), -0.75);
  // A one-way road fills the whole width.
  assert.equal(laneCentre({ lanes: 2, both: 0 }, 0, 0, 'right'), -0.5);
});

test('lane lines stop short of junctions and at the crosswalk before them', () => {
  const start = london;
  const crosswalk = east(start, 186);
  const junction = east(start, 200);
  const end = east(start, 400);
  const way = { coordinates: [start, east(start, 100), crosswalk, junction, end], nodes: [1, 2, 3, 4, 5],
    tags: { highway: 'primary', lanes: '4' } };
  const features = wayMarkings(way, { junction: (id) => id === 4, crossing: (id) => (id === 3 ? 2 : 0) });
  const lines = features.filter(({ properties }) => properties.marking === 'lanes');
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[0].properties, { marking: 'lanes', lanes: 4, road: 'major' });
  // The first stops 2 m before the crosswalk, the second starts clear of the cross street.
  assert.ok(Math.abs(lengthOf(lines[0].geometry.coordinates) - 184) < 0.5);
  const clearance = 200 - lengthOf(lines[1].geometry.coordinates);
  assert.ok(clearance > 4 && clearance < 10, String(clearance));
  // A crosswalk mapped as a footway is drawn from the footway, not again here.
  assert.equal(features.filter(({ properties }) => properties.marking === 'crossing').length, 0);
});

test('two-lane roads keep a centre line on main roads only, and bridges get no markings', () => {
  const way = (tags) => ({ coordinates: [london, east(london, 100)], nodes: [1, 2], tags });
  assert.equal(wayMarkings(way({ highway: 'secondary', lanes: '2' }), none).length, 1);
  assert.equal(wayMarkings(way({ highway: 'residential', lanes: '2' }), none).length, 0);
  assert.equal(wayMarkings(way({ highway: 'residential', lanes: '4' }), none).length, 1);
  assert.equal(wayMarkings(way({ highway: 'primary', lanes: '4', bridge: 'yes' }), none).length, 0);
});

test('turn lane arrows sit before the junction the road leads to, one in each lane', () => {
  const junction = east(london, 120);
  const way = { coordinates: [london, junction], nodes: [1, 2],
    tags: { highway: 'secondary', oneway: 'yes', lanes: '3', 'turn:lanes': 'left|through|through;right' } };
  const arrows = wayMarkings(way, { junction: (id) => id === 2, crossing: () => 0 })
    .filter(({ properties }) => properties.marking === 'arrow');
  assert.equal(arrows.length, 3);
  // Traffic runs east, so the left lane is the northern one; every arrow ends a few metres short of the junction.
  const north = (arrow) => Math.max(...arrow.geometry.coordinates.flat(2).map(([, lat]) => lat));
  assert.ok(north(arrows[0]) > north(arrows[1]) && north(arrows[1]) > north(arrows[2]));
  for (const arrow of arrows) {
    const tip = Math.max(...arrow.geometry.coordinates.flat(2).map(([lon]) => lon));
    assert.ok(tip < junction[0] && tip > east(london, 100)[0]);
  }
  // No arrows where the road ends without a junction, or where the turn lanes don't match the lane count.
  assert.equal(wayMarkings(way, none).filter(({ properties }) => properties.marking === 'arrow').length, 0);
  const mismatched = { ...way, tags: { ...way.tags, lanes: '4' } };
  assert.equal(wayMarkings(mismatched, { junction: (id) => id === 2, crossing: () => 0 })
    .filter(({ properties }) => properties.marking === 'arrow').length, 0);
});

test('a crosswalk mapped as a point is drawn once, across the road', () => {
  const way = { coordinates: [london, east(london, 50), east(london, 100)], nodes: [1, 2, 3],
    tags: { highway: 'tertiary', lanes: '2' } };
  const drawnCrossings = new Set();
  const features = wayMarkings(way, { junction: () => false, crossing: (id) => (id === 2 ? 1 : 0), drawnCrossings });
  const [crossing] = features.filter(({ properties }) => properties.marking === 'crossing');
  const [[lon0, lat0], [lon1, lat1]] = crossing.geometry.coordinates;
  assert.equal(lon0, lon1);
  assert.ok(lat0 > london[1] && lat1 < london[1]);
  // As wide as the road is drawn, with a little to spare.
  assert.ok(Math.abs((lat0 - lat1) * metresPerDegree - drawnWidth('major', london[1]) * 1.1) < 0.1);
  assert.equal(wayMarkings(way, { junction: () => false, crossing: (id) => (id === 2 ? 1 : 0), drawnCrossings })
    .filter(({ properties }) => properties.marking === 'crossing').length, 0);
});

test('junctions are nodes where three or more road ends meet', () => {
  const table = new NodeTable();
  for (const id of [3, 1, 2, 3, 4]) table.add(id);
  table.seal();
  assert.deepEqual([...table.ids()], [1, 2, 3, 4]);
  countArms(table, [
    oplWay('w10 v1 dV c0 t i0 u Thighway=secondary,lanes=4 Nn1,n2,n3'),
    oplWay('w11 v1 dV c0 t i0 u Thighway=secondary Nn3,n4'),
    oplWay('w12 v1 dV c0 t i0 u Thighway=service Nn2,n9'),
    oplWay('w13 v1 dV c0 t i0 u Thighway=residential Nn8,n3,n7'),
  ]);
  // Node 2 has a driveway only; node 3 is a street crossing the road.
  assert.deepEqual([...table.arms], [1, 2, 4, 1]);
  assert.equal(oplWay('n5 v1 dV c0 t i0 u T x1 y2'), undefined);
});

test('a long road shows in every grid cell it crosses', () => {
  assert.deepEqual(markingCells({ type: 'LineString', coordinates: [[-0.06, 51.51], [-0.01, 51.51]] }), ['-2_1030', '-1_1030']);
});

const hasOsmium = spawnSync('osmium', ['--version']).status === 0;
test('builds markings from an OpenStreetMap extract with Osmium', { skip: !hasOsmium && 'Osmium is not installed' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wayline-markings-'));
  try {
    // A one-way street in Bogotá with three turn lanes, ending where a street crosses it, and a crosswalk before it.
    const node = (id, lon, lat, tags = '') => `<node id="${id}" lat="${lat}" lon="${lon}" version="1">${tags}</node>`;
    const way = (id, nodes, tags) => `<way id="${id}" version="1">${nodes.map((ref) => `<nd ref="${ref}"/>`).join('')}${
      Object.entries(tags).map(([k, v]) => `<tag k="${k}" v="${v}"/>`).join('')}</way>`;
    await writeFile(join(dir, 'city.osm'), `<?xml version="1.0" encoding="UTF-8"?><osm version="0.6">
      ${node(1, -74.0730, 4.6100)}${node(2, -74.0720, 4.6100)}${node(3, -74.0718, 4.6100, '<tag k="highway" v="crossing"/>')}
      ${node(4, -74.0716, 4.6100)}${node(5, -74.0716, 4.6110)}${node(6, -74.0716, 4.6090)}${node(7, -74.0700, 4.6100)}
      ${way(10, [1, 2, 3, 4], { highway: 'primary', oneway: 'yes', lanes: '3', 'turn:lanes': 'left|through|right' })}
      ${way(11, [4, 7], { highway: 'primary', oneway: 'yes' })}
      ${way(12, [5, 4, 6], { highway: 'residential' })}
    </osm>`);
    await prepareStreetMarkings({ osmium: 'osmium', extract: join(dir, 'city.osm'), dataDir: dir,
      output: join(dir, 'street-markings.geojson'), bounds: [-75, 4, -73, 5], cellsDirectory: join(dir, 'street-markings') });
    const regional = JSON.parse(await readFile(join(dir, 'street-markings.geojson'), 'utf8'));
    const kinds = regional.features.map(({ properties }) => properties.marking).sort();
    assert.deepEqual(kinds, ['arrow', 'arrow', 'arrow', 'crossing', 'lanes']);
    const { cells, size } = JSON.parse(await readFile(join(dir, 'street-markings', 'cells.json'), 'utf8'));
    assert.equal(size, 0.05);
    const cell = JSON.parse(await readFile(join(dir, 'street-markings', cells[0] + '.json'), 'utf8'));
    assert.equal(cell.features.length, 5);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test('node ids go to osmium one per line, written in blocks so a continent fits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'node-ids-'));
  try {
    const ids = Float64Array.from({ length: 10 }, (_, i) => 12_000_000_000 + i);
    await writeNodeIds(join(dir, 'ids.txt'), ids, 3);
    assert.equal(await readFile(join(dir, 'ids.txt'), 'utf8'), Array.from(ids, (id) => 'n' + id).join('\n') + '\n');
    await writeNodeIds(join(dir, 'none.txt'), new Float64Array(0));
    assert.equal(await readFile(join(dir, 'none.txt'), 'utf8'), '\n');
  } finally {
    await rm(dir, { recursive: true });
  }
});
