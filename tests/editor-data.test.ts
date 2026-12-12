import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

// The full editor's data, edits, upload document and kinds of feature. None of this touches the page or the network.
let server: ViteDevServer;
let graph: typeof import('../src/editor/osm-graph.ts');
let actions: typeof import('../src/editor/actions.ts');
let change: typeof import('../src/editor/osm-change.ts');
let presets: typeof import('../src/editor/presets.ts');

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  graph = await server.ssrLoadModule('/src/editor/osm-graph.ts') as typeof graph;
  actions = await server.ssrLoadModule('/src/editor/actions.ts') as typeof actions;
  change = await server.ssrLoadModule('/src/editor/osm-change.ts') as typeof change;
  presets = await server.ssrLoadModule('/src/editor/presets.ts') as typeof presets;
});
after(() => server?.close());

// A small street with a bench on it and a park beside it, in no particular city.
const download = () => [
  { type: 'node', id: 1, version: 3, lat: 10, lon: 20 },
  { type: 'node', id: 2, version: 1, lat: 10, lon: 20.001 },
  { type: 'node', id: 3, version: 1, lat: 10, lon: 20.002, tags: { amenity: 'bench' } },
  { type: 'node', id: 4, version: 1, lat: 10.001, lon: 20 },
  { type: 'node', id: 5, version: 1, lat: 10.001, lon: 20.001 },
  { type: 'node', id: 6, version: 1, lat: 10.002, lon: 20.001 },
  { type: 'way', id: 10, version: 7, nodes: [1, 2, 3], tags: { highway: 'residential', name: 'Elm Street' } },
  { type: 'way', id: 11, version: 2, nodes: [4, 5, 6, 4], tags: { leisure: 'park' } },
  { type: 'relation', id: 20, version: 1, members: [{ type: 'way', ref: 10, role: '' }], tags: { type: 'route', route: 'bus' } },
] as import('../src/editor/osm-graph.ts').JsonElement[];

function loaded() {
  const history = new graph.History();
  history.base.add(download());
  return history;
}

test('downloaded data is read into points, lines, areas and relations', () => {
  const g = loaded().graph;
  assert.deepEqual(g.node('n1')?.loc, [20, 10]);
  assert.deepEqual(g.way('w10')?.nodes, ['n1', 'n2', 'n3']);
  assert.deepEqual(g.parentWays('n2').map((way) => way.id), ['w10']);
  assert.deepEqual(g.parentRelations('w10').map((relation) => relation.id), ['r20']);
  assert.equal(graph.isClosed(g.way('w11')!), true);
});

test('undo and redo step through edits, and an edit after undo drops the redo', () => {
  const history = loaded();
  history.perform('Renamed Elm Street', actions.setTags(history.graph, 'w10', { highway: 'residential', name: 'Oak Street' }));
  history.perform('Moved a corner', actions.moveNode(history.graph, 'n5', [20.0012, 10.0011]));
  assert.equal(history.undo(), 'Moved a corner');
  assert.deepEqual(history.graph.node('n5')?.loc, [20.001, 10.001]);
  assert.equal(history.graph.way('w10')?.tags.name, 'Oak Street');
  assert.equal(history.redo(), 'Moved a corner');
  history.undo();
  history.undo();
  assert.equal(history.graph.way('w10')?.tags.name, 'Elm Street');
  history.perform('Added a bench', actions.addNode(history.graph, [20.0005, 10.0005], { amenity: 'bench' })[0]);
  assert.equal(history.redo(), undefined);
  assert.equal(graph.changeCount(graph.changes(history.graph)), 1);
});

test('setting tags drops empty keys and values, and putting a value back is no change', () => {
  let g = loaded().graph;
  g = actions.setTags(g, 'w10', { highway: 'residential', name: 'Elm Street', surface: ' ', '': 'x' });
  assert.deepEqual(g.way('w10')?.tags, { highway: 'residential', name: 'Elm Street' });
  assert.equal(graph.changeCount(graph.changes(g)), 0);
});

test('deleting a corner keeps an area closed, and an area left with two corners goes with its spare points', () => {
  const g = actions.deleteNode(loaded().graph, 'n5');
  // Two corners are no longer an area, so the park goes, and its last untagged corners with it.
  assert.equal(g.way('w11'), undefined);
  assert.equal(g.node('n4'), undefined);
  assert.equal(g.node('n6'), undefined);
});

test('deleting the first point of a loop keeps it a loop', () => {
  const history = new graph.History();
  history.base.add([
    ...[1, 2, 3, 4].map((id) => ({ type: 'node' as const, id, lat: id, lon: id * 2 })),
    { type: 'way', id: 9, nodes: [1, 2, 3, 4, 1], tags: { building: 'yes' } },
  ]);
  const g = actions.deleteNode(history.graph, 'n1');
  assert.deepEqual(g.way('w9')?.nodes, ['n2', 'n3', 'n4', 'n2']);
});

test('deleting a line keeps tagged points and points other lines use, and leaves its relation', () => {
  const g = actions.deleteWay(loaded().graph, 'w10');
  assert.equal(g.way('w10'), undefined);
  assert.equal(g.node('n1'), undefined);
  assert.ok(g.node('n3'), 'the bench stays');
  assert.equal(g.entity('r20'), undefined, 'a relation left with no members goes too');
  const { deleted } = graph.changes(g);
  assert.deepEqual(deleted.map((e) => e.id).sort(), ['n1', 'n2', 'r20', 'w10']);
});

test('splitting a road keeps its tags on both halves and both stay on the bus route', () => {
  const [g, second] = actions.splitWay(loaded().graph, 'w10', 'n2');
  assert.ok(second);
  assert.deepEqual(g.way('w10')?.nodes, ['n1', 'n2']);
  assert.deepEqual(g.way(second!)?.nodes, ['n2', 'n3']);
  assert.equal(g.way(second!)?.tags.name, 'Elm Street');
  const route = g.entity('r20') as import('../src/editor/osm-graph.ts').OsmRelation;
  assert.deepEqual(route.members.map((m) => m.ref), ['w10', second]);
  assert.equal(actions.canSplit(g, 'n1'), false);
  assert.equal(actions.canSplit(loaded().graph, 'n2'), true);
});

test('the upload creates points before the line that uses them and deletes in the opposite order', () => {
  let g = loaded().graph;
  let a: string; let b: string; let way: string;
  [g, a] = actions.addNode(g, [20.01, 10.01]);
  [g, b] = actions.addNode(g, [20.02, 10.02]);
  [g, way] = actions.addWay(g, [a, b], { highway: 'footway', name: 'Lane <"A" & B>' });
  g = actions.moveNode(g, 'n2', [20.0011, 10.0001]);
  g = actions.deleteWay(g, 'w11');
  const xml = change.osmChangeXml(graph.changes(g), 99);
  assert.match(xml, /^<osmChange version="0.6" generator="Wayline"><create><node id="-1" changeset="99" lat="10.0100000" lon="20.0100000"><\/node>/);
  assert.ok(xml.indexOf('<way id="-3"') > xml.indexOf('<node id="-2"'));
  assert.match(xml, /<nd ref="-1"\/><nd ref="-2"\/><tag k="highway" v="footway"\/><tag k="name" v="Lane &lt;&quot;A&quot; &amp; B&gt;"\/>/);
  assert.match(xml, /<modify><node id="2" version="1" changeset="99" lat="10.0001000" lon="20.0011000"><\/node><\/modify>/);
  assert.ok(xml.indexOf('<way id="11" version="2" changeset="99"/>') < xml.indexOf('<node id="4" version="1"'));
  assert.equal(way, 'w-3');
});

test('the upload reply gives each new feature its OpenStreetMap id', () => {
  const ids = change.uploadedIds('<diffResult version="0.6"><node old_id="-1" new_id="501" new_version="1"/><way old_id="-3" new_id="77" new_version="1"/><node old_id="2" new_id="2" new_version="2"/></diffResult>');
  assert.equal(ids.get('n-1'), 'n501');
  assert.equal(ids.get('w-3'), 'w77');
});

test('a closed way is an area or a loop of line depending on its tags, as in iD', async () => {
  const { areaKeys } = await presets.loadPresets();
  const way = (tags: Record<string, string>) => ({ type: 'way' as const, id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'], tags });
  assert.equal(graph.isArea(way({ leisure: 'park' }), areaKeys), true);
  assert.equal(graph.isArea(way({ building: 'yes' }), areaKeys), true);
  assert.equal(graph.isArea(way({ highway: 'residential', junction: 'roundabout' }), areaKeys), false);
  assert.equal(graph.isArea(way({ barrier: 'fence' }), areaKeys), false);
  assert.equal(graph.isArea(way({ highway: 'pedestrian', area: 'yes' }), areaKeys), true);
  assert.equal(graph.isArea(way({}), areaKeys), false);
});

test('features get the kind that fits their tags, and everyday words find kinds for each way of drawing', async () => {
  const loadedPresets = await presets.loadPresets();
  const match = (tags: Record<string, string>, geometry: import('../src/editor/presets.ts').Geometry) => presets.matchType(loadedPresets, tags, geometry).id;
  assert.equal(match({ highway: 'residential' }, 'line'), 'highway/residential');
  assert.equal(match({ building: 'yes' }, 'area'), 'building');
  assert.equal(match({ building: 'house' }, 'area'), 'building/house');
  assert.equal(match({ amenity: 'bench' }, 'point'), 'amenity/bench');
  assert.equal(match({ foo: 'bar' }, 'line'), 'line');
  const first = (text: string, geometry: import('../src/editor/presets.ts').Geometry) => presets.searchTypes(loadedPresets, text, geometry)[0]?.id;
  assert.equal(first('road', 'line')?.startsWith('highway/'), true);
  assert.equal(first('sidewalk', 'line'), 'highway/footway/sidewalk');
  assert.equal(first('fence', 'line'), 'barrier/fence');
  assert.equal(first('park', 'area'), 'leisure/park');
  assert.equal(first('house', 'area'), 'building/house');
  assert.equal(first('bench', 'point'), 'amenity/bench');
  assert.equal(presets.searchTypes(loadedPresets, '', 'line')[0]?.id, 'highway/residential');
  assert.ok(presets.searchTypes(loadedPresets, 'park', 'line').every((type) => type.geometry.includes('line')));
});

test('changing what a feature is keeps its name and other details', async () => {
  const loadedPresets = await presets.loadPresets();
  const type = (id: string) => loadedPresets.types.find((t) => t.id === id)!;
  const tags = presets.changeType({ highway: 'residential', name: 'Elm Street', surface: 'asphalt' }, type('highway/residential'), type('highway/service'), loadedPresets.areaKeys);
  assert.deepEqual(tags, { highway: 'service', name: 'Elm Street', surface: 'asphalt' });
  assert.deepEqual(presets.changeType({ area: 'yes' }, type('area'), type('leisure/park'), loadedPresets.areaKeys), { leisure: 'park' });
  assert.deepEqual(presets.changeType({}, undefined, type('building'), loadedPresets.areaKeys), { building: 'yes' });
  const fields = presets.typeFields(loadedPresets, type('highway/residential'), { highway: 'residential', lit: 'yes' });
  assert.equal(fields.shown[0], 'name');
  assert.ok(fields.shown.includes('surface') && fields.shown.includes('lit'));
  assert.ok(fields.more.includes('width') && !fields.more.includes('lit'));
});

test('tunnel and bridge names only show on a tunnel or a bridge, and Structure counts as filled for either', async () => {
  const loadedPresets = await presets.loadPresets();
  const road = loadedPresets.types.find((t) => t.id === 'highway/tertiary')!;
  const plain = presets.typeFields(loadedPresets, road, { highway: 'tertiary' });
  assert.ok(plain.shown.includes('structure') && !plain.shown.includes('tunnel/name'));
  assert.ok(!plain.more.includes('bridge/name'));
  const tunnel = presets.typeFields(loadedPresets, road, { highway: 'tertiary', tunnel: 'yes' });
  assert.ok(tunnel.shown.includes('tunnel/name'));
  const bridge = presets.typeFields(loadedPresets, road, { highway: 'tertiary', bridge: 'yes' });
  assert.ok(bridge.more.includes('bridge/name') && !bridge.shown.includes('tunnel/name'));
  assert.deepEqual(loadedPresets.fields.structure.keys, ['bridge', 'tunnel', 'embankment', 'cutting', 'ford']);
});

test('a corner splits the lines it is inside of, but never a loop such as a park', () => {
  const g = loaded().graph;
  assert.deepEqual(actions.splittableWays(g, 'n2').map((way) => way.id), ['w10']);
  assert.equal(actions.canSplit(g, 'n1'), false);
  assert.equal(actions.canSplit(g, 'n5'), false);
});
