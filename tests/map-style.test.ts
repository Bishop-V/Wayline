import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { createExpression, createPropertyExpression, featureFilter, latest, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';

// The app skips MapLibre's own style validation at runtime, so check the generated style here.
let server: ViteDevServer;
let mapStyle: typeof import('../src/map-style.ts').mapStyle;
let mapPalette: typeof import('../src/map-palette.ts').mapPalette;
let poiStyle: typeof import('../src/poi-symbols.ts').poiStyle;
let filterKinds: typeof import('../src/map-style.ts').filterKinds;

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  ({ mapStyle, filterKinds } = await server.ssrLoadModule('/src/map-style.ts'));
  ({ mapPalette } = await server.ssrLoadModule('/src/map-palette.ts'));
  ({ poiStyle } = await server.ssrLoadModule('/src/poi-symbols.ts'));
});
after(() => server?.close());

for (const theme of ['light', 'dark'] as const) {
  test(`the ${theme} map style is valid`, () => {
    const style = mapStyle(theme);
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
    // Labels draw above every line and fill, and each layer id appears once. The ground's one-way arrows are
    // paint on the road and its bike symbols, so they lie under its bridges.
    const labels = style.layers.filter(({ id }) => !/^(roads_oneway(_local|_access)?|street_cycle_marks)$/.test(id));
    const firstSymbol = labels.findIndex(({ type }) => type === 'symbol');
    assert.ok(labels.slice(firstSymbol).every(({ type }) => type === 'symbol'));
    assert.equal(new Set(style.layers.map(({ id }) => id)).size, style.layers.length);
    // Every map label takes part in collisions, so two names never draw on top of each other.
    for (const layer of style.layers) {
      // The wheelchair sign is painted on its spot, so names go over it. What holds arrows off draws nothing.
      if (layer.type !== 'symbol' || ['parking_spot_signs', 'arrows_clear_crossings', 'arrows_clear_under', 'names_clear_under'].includes(layer.id)) continue;
      for (const key of ['text-allow-overlap', 'text-ignore-placement', 'icon-ignore-placement', 'text-overlap'] as const) {
        assert.ok(!layer.layout?.[key], `${layer.id} sets ${key}`);
      }
    }
  });

  test(`the ${theme} palette separates road classes`, () => {
    const palette = mapPalette(theme);
    assert.equal(new Set([palette.highway, palette.major, palette.minor_b, palette.other]).size, 4);
  });
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('place icons stay legible in white on every category colour', () => {
  for (const kind of ['restaurant', 'cafe', 'supermarket', 'park', 'hospital', 'pharmacy', 'hotel', 'museum',
    'station', 'school', 'university', 'parking', 'fuel', 'place_of_worship', 'unknown_kind']) {
    const { color } = poiStyle(kind);
    assert.ok((1.05) / (luminance(color) + 0.05) >= 3, `${kind} ${color}`);
  }
});

test('roads meet as one shape, and parking and traffic lights sit at the right depth', () => {
  const style = mapStyle('light');
  const ids = style.layers.map(({ id }) => id);
  const index = (id: string) => {
    assert.ok(ids.includes(id), id);
    return ids.indexOf(id);
  };
  // Ground-level road casings sit under every road fill from street zooms, so crossings have no seam.
  for (const id of ['roads_major_casing_early', 'roads_highway_casing_early']) {
    assert.equal(style.layers[index(id)].maxzoom, 12);
  }
  for (const layer of style.layers) {
    if (layer.type !== 'line' || !layer.id.startsWith('roads_') || layer.paint?.['line-dasharray']) continue;
    assert.equal(layer.layout?.['line-join'], 'round', layer.id);
    if (/^roads_(?:bridges|tunnels)_/.test(layer.id) || layer.id === 'roads_other_sidewalk' || layer.id.startsWith('roads_rail')) continue;
    // Lanes and driveways end square close in; other ground-level roads end flush (butt) close in.
    const lane = ['roads_minor_service', 'roads_other'].includes(layer.id);
    assert.deepEqual(layer.layout?.['line-cap'], ['step', ['zoom'], 'round', 16, lane ? 'square' : 'butt'], layer.id);
  }
  assert.ok(index('parking') < index('buildings'));
  assert.ok(index('parking_aisles') > index('roads_minor_service') && index('parking_aisles') < index('roads_minor'));
  // Traffic lights are placed before every label, so names make room for them.
  const firstSymbol = style.layers.findIndex(({ type }) => type === 'symbol');
  assert.equal(index('traffic_signals'), style.layers.length - 1);
  assert.ok(firstSymbol < index('traffic_signals'));
  // Google Maps shows traffic lights and restrooms from its zoom 18, MapLibre 17.
  assert.equal(style.layers[index('traffic_signals')].minzoom, 17);
  assert.equal(style.layers[index('restrooms')].minzoom, 17);
  assert.ok(firstSymbol < index('restrooms'));
});

test('service roads, driveways and parking aisles draw at one width, with no edge', () => {
  // Without the streets' own tiles, under which the service roads' line is narrower.
  const style = mapStyle('light', { lazyDetails: false });
  const layer = (id: string) => style.layers.find((item) => item.id === id);
  const service = layer('roads_minor_service');
  const aisles = layer('parking_aisles');
  assert.ok(service?.type === 'line' && aisles?.type === 'line');
  assert.deepEqual(service.paint?.['line-width'], aisles.paint?.['line-width']);
  assert.deepEqual(service.layout?.['line-cap'], aisles.layout?.['line-cap']);
  // Both settle on the streets' colour close in, so no aisle shows as a pale strip over the lane it leads off.
  for (const line of [service, aisles]) {
    assert.equal((line.paint?.['line-color'] as unknown[]).at(-1), mapPalette('light').streetClose, line.id);
  }
  assert.equal(layer('roads_minor_service_casing'), undefined);
  assert.equal(mapPalette('light').minor_service, mapPalette('light').other);
});

test('primary roads draw as highways zoomed out, and through town only where they carry a route number', () => {
  const palette = mapPalette('light');
  const layers = mapStyle('light').layers as { id: string; paint?: Record<string, unknown> }[];
  const at = (id: string, property: 'line-color' | 'line-opacity') => {
    const value = layers.find((layer) => layer.id === id)!.paint?.[property];
    const parsed = createPropertyExpression(value, id + '.' + property, latest.paint_line[property] as never);
    assert.equal(parsed.result, 'success', id + ' ' + property);
    return (zoom: number, properties: Record<string, unknown>) =>
      String((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom }, { type: 2, properties }));
  };
  const color = at('roads_major', 'line-color');
  const is = (value: string, hex: string) => {
    const [r, g, b] = [1, 3, 5].map((start) => parseInt(hex.slice(start, start + 2), 16) / 255);
    const rgba = value.match(/[\d.]+/g)!.map(Number);
    return [r, g, b].every((part, index) => Math.abs(rgba[index] / (rgba[0] > 1 || rgba[1] > 1 ? 255 : 1) - part) < 0.01);
  };
  const numbered = { kind_detail: 'primary', ref: '7' }, street = { kind_detail: 'primary' };
  assert.ok(is(color(8, street), palette.highway), 'zoomed out, every primary road keeps the highway line whole');
  for (const zoom of [11, 14, 16.5]) {
    assert.ok(is(color(zoom, numbered), palette.highway), `numbered route at ${zoom}`);
    assert.ok(is(color(zoom, { kind_detail: 'trunk' }), palette.highway), `trunk at ${zoom}`);
  }
  // Other main streets are one flat pale band at city level, and white with an edge close in.
  const edge = at('roads_major_casing_late', 'line-opacity');
  for (const properties of [street, { kind_detail: 'secondary', ref: '2' }]) {
    assert.ok(is(color(14, properties), palette.arterial));
    assert.equal(edge(14, properties), '0');
    assert.ok(is(color(16.5, properties), palette.major));
    assert.equal(edge(16.5, properties), '1');
  }
  assert.equal(edge(14, numbered), '1');
  // Side streets are paler than main streets at city level.
  assert.ok(is(at('roads_minor', 'line-color')(14, {}), palette.minor_far));
});

const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} map names pass WCAG AA on their halos and the land`, () => {
    const palette = mapPalette(theme);
    const names: [string, string][] = [
      [palette.roads_label_minor, palette.roads_label_minor_halo],
      [palette.roads_label_major, palette.roads_label_major_halo],
      [palette.subplace_label, palette.subplace_label_halo],
      [palette.city_label, palette.city_label_halo],
      [palette.address_label, palette.address_label_halo],
    ];
    for (const [text, halo] of names) {
      assert.ok(contrast(text, halo) >= 4.5, `${text} on ${halo}`);
      assert.ok(contrast(text, palette.background) >= 4.5, `${text} on ${palette.background}`);
    }
    for (const text of [palette.state_label, palette.country_label]) {
      assert.ok(contrast(text, palette.background) >= 4.5, `${text} on ${palette.background}`);
    }
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`${theme} map names sit on a soft glow, and water names have none, as on Google Maps`, () => {
    const style = mapStyle(theme);
    const palette = mapPalette(theme);
    const named = style.layers.filter((layer) => layer.type === 'symbol' && layer.paint?.['text-halo-color'] !== undefined);
    assert.ok(named.length > 5);
    for (const layer of named) {
      const paint = layer.paint as Record<string, unknown>;
      if (layer.id.startsWith('water_')) {
        assert.equal(paint['text-halo-width'], 0, layer.id);
        // With no glow, the name has to read on the water itself.
        if (typeof paint['text-color'] === 'string') {
          assert.ok(contrast(paint['text-color'], palette.water) >= 4.5, `${layer.id} ${paint['text-color']} on ${palette.water}`);
        }
      } else {
        assert.ok(Number(paint['text-halo-width']) >= 1.5, layer.id);
        assert.ok(Number(paint['text-halo-blur']) > 0, layer.id);
      }
    }
  });
}

test('local streets are flat until close in, and main roads turn white with a darker edge, as on Google Maps', () => {
  const palette = mapPalette('light');
  // Local streets are a light slate, not white on near-white, so they read from the overview.
  assert.ok(contrast(palette.minor_b, palette.background) >= 1.15);
  assert.ok(contrast(palette.major_casing_late, palette.major) >= 1.8);
  const layers = mapStyle('light').layers as { id: string; paint?: Record<string, unknown> }[];
  const opacity = (id: string) => layers.find((layer) => layer.id === id)!.paint?.['line-opacity'];
  assert.deepEqual(opacity('roads_minor_casing'), ['step', ['zoom'], 0, 16, 1], 'roads_minor_casing');
  for (const id of ['roads_bridges_minor_casing', 'roads_bridges_major_casing']) {
    assert.equal(opacity(id), 1, id);
  }
  // Parks and water stay clearly apart from the land.
  assert.ok(contrast(palette.park_b, palette.background) >= 1.2);
  assert.ok(contrast(palette.water, palette.background) >= 1.4);
});

test('benches get an icon only when they have a name', () => {
  const pois = mapStyle('light').layers.find(({ id }) => id === 'pois') as { filter: unknown };
  const { filter } = featureFilter(pois.filter as never, 'layers.pois.filter');
  const shows = (properties: Record<string, unknown>) =>
    filter({ zoom: 18 } as never, { type: 1, properties: { min_zoom: 15, ...properties } } as never);
  assert.equal(shows({ kind: 'bench' }), false);
  assert.equal(shows({ kind: 'bench', name: 'Memorial Bench' }), true);
  assert.equal(shows({ kind: 'drinking_water' }), true);
});

test('buildings first show at the zoom Google Maps shows them, and main roads stay wider than local streets', () => {
  // Without the streets' own tiles, which narrow the lines under them.
  const style = mapStyle('light', { lazyDetails: false });
  const buildings = style.layers.find(({ id }) => id === 'buildings');
  // MapLibre zoom 16 is Google Maps zoom 17, the first level where Google draws building outlines.
  assert.equal(buildings?.minzoom, 16);
  const opacity = buildings?.type === 'fill' ? buildings.paint?.['fill-opacity'] : undefined;
  assert.equal(opacity, 1);
  const widthAt = (id: string, zoom: number) => {
    const layer = style.layers.find((l) => l.id === id);
    const curve = (layer?.type === 'line' ? layer.paint?.['line-width'] : undefined) as unknown[];
    const index = curve.indexOf(zoom, 3);
    const width = curve[index + 1];
    // A road width that depends on the road's class ends with the width for any other road.
    return typeof width === 'number' ? width : (width as unknown[]).at(-1) as number;
  };
  for (const zoom of [14, 15, 16, 18]) {
    assert.ok(widthAt('roads_major', zoom) > widthAt('roads_minor', zoom), `zoom ${zoom}`);
    // A highway keeps a 1px edge on each side, which a main street's flat band has none of.
    assert.ok(widthAt('roads_highway', zoom) + 2 > widthAt('roads_major', zoom), `zoom ${zoom}`);
  }
});

test('close in, every street keeps to its place on the ground, at every zoom between two stops too', async () => {
  const { roadWidth, widthAt } = await server.ssrLoadModule('/src/map-detail.ts') as typeof import('../src/map-detail.ts');
  // The basemap's lines where they are the streets. Under the streets' tiles they are narrower, tested below.
  const style = mapStyle('light', { lazyDetails: false });
  const drawn = (id: string, zoom: number, properties: Record<string, string>) => {
    const paint = style.layers.find((layer) => layer.id === id)!.paint as Record<string, unknown>;
    const parsed = createExpression(paint['line-width'] as never, 'line-width');
    assert.equal(parsed.result, 'success');
    return (parsed.value as { evaluate: (globals: object, feature: object) => number }).evaluate({ zoom }, { type: 2, properties });
  };
  const streets = [['roads_minor', 'local', {}], ['roads_link', 'local', {}], ['roads_other', 'service', { kind: 'other' }],
    ['roads_major', 'major', { kind_detail: 'secondary' }], ['roads_highway', 'highway', { kind_detail: 'motorway' }]] as const;
  for (const [id, road, properties] of streets) {
    for (const zoom of [17, 17.25, 17.5, 18, 18.5, 19]) {
      const ground = widthAt(roadWidth[road], 18) * 2 ** (zoom - 18);
      assert.ok(Math.abs(drawn(id, zoom, properties) / ground - 1) < 0.04, `${id} at ${zoom}: ${drawn(id, zoom, properties)} for ${ground}`);
      assert.ok(Math.abs(drawn(id, zoom, properties) - widthAt(roadWidth[road], zoom)) < 0.01, `${id} at ${zoom}`);
    }
  }
});

test('at city zoom each class of main street has its own width, above a side street\'s', async () => {
  const { roadWidth, widthAt } = await server.ssrLoadModule('/src/map-detail.ts') as typeof import('../src/map-detail.ts');
  const layer = mapStyle('light').layers.find((l) => l.id === 'roads_major') as { paint: Record<string, unknown> };
  const parsed = createExpression(layer.paint['line-width'], { type: 'number', 'property-type': 'data-constant',
    expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
  assert.equal(parsed.result, 'success');
  const width = (zoom: number, kind_detail: string) => (parsed.value as { evaluate: (...args: unknown[]) => number })
    .evaluate({ zoom }, { type: 2, properties: { kind: 'major_road', kind_detail } });
  for (const zoom of [12, 13, 14, 15, 16]) {
    assert.ok(width(zoom, 'primary') > width(zoom, 'secondary'), `primary at ${zoom}`);
    assert.ok(width(zoom, 'secondary') > width(zoom, 'tertiary'), `secondary at ${zoom}`);
    assert.ok(width(zoom, 'tertiary') > widthAt(roadWidth.local, zoom), `tertiary at ${zoom}`);
    assert.ok(width(zoom, 'primary') <= widthAt(roadWidth.highway, zoom), `primary under highway at ${zoom}`);
  }
  for (const [zoom, expected] of [[12, 1.8], [15, 5.4]]) assert.equal(width(zoom, 'secondary'), expected);
});

test('a selected area\'s own map label can be found by kind in every place label layer', () => {
  // The WebGL map copies the selected city or neighbourhood's label above the pins, limited to the kinds its layer draws.
  const layers = mapStyle('light').layers;
  const kinds = (id: string) => filterKinds(layers.find((layer) => layer.id === id)?.filter);
  assert.deepEqual(kinds('places_locality'), ['locality']);
  assert.deepEqual(kinds('places_region'), ['region']);
  assert.deepEqual(kinds('places_country'), ['country']);
  assert.ok(kinds('places_subplace')?.includes('neighbourhood'));
  assert.deepEqual(filterKinds(['in', 'kind', 'neighbourhood', 'macrohood']), ['neighbourhood', 'macrohood']);
  assert.deepEqual(filterKinds(['==', ['get', 'kind'], 'locality']), ['locality']);
  assert.equal(filterKinds(['==', 'name', 'Calgary']), undefined);
  assert.equal(filterKinds(undefined), undefined);
});

test('zoomed out, highways keep clear class hierarchy from motorways down to primary roads', () => {
  const style = mapStyle('light');
  const paint = (id: string, property: 'line-width' | 'line-gap-width') => {
    const layer = style.layers.find((l) => l.id === id);
    const value = layer?.type === 'line' ? layer.paint?.[property] : undefined;
    const parsed = createExpression(value, { type: 'number', 'property-type': 'data-constant', expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
    assert.equal(parsed.result, 'success', id + ' ' + property);
    return (zoom: number, kind_detail: string) => (parsed.value as { evaluate: (...args: unknown[]) => number })
      .evaluate({ zoom }, { type: 2, properties: { kind: 'major_road', kind_detail } });
  };
  const motorwayWidth = paint('roads_highway', 'line-width');
  const motorwayEdge = paint('roads_highway_casing_early', 'line-width');
  const majorWidth = paint('roads_major', 'line-width');
  const majorEdge = paint('roads_major_casing_early', 'line-width');
  for (const zoom of [5, 6, 7, 8.5, 10]) {
    const motorwayTotal = motorwayWidth(zoom, '') + 2 * motorwayEdge(zoom, '');
    const trunkTotal = majorWidth(zoom, 'trunk') + 2 * majorEdge(zoom, 'trunk');
    // Motorways lead the continental network while trunk roads stay visibly lighter zoomed out.
    assert.ok(trunkTotal < motorwayTotal, `trunk lighter than motorway at ${zoom}`);
    assert.ok(trunkTotal > 0.6, `trunk visible at ${zoom}`);
  }
  for (const zoom of [7, 8, 9]) {
    const total = (kind: string) => majorWidth(zoom, kind) + 2 * majorEdge(zoom, kind);
    assert.ok(total('primary') >= 0.9 && total('primary') <= total('trunk') * 0.7, `primary at ${zoom}`);
    assert.ok(total('trunk') <= 3.0, `trunk at ${zoom}`);
    // One with no route number has no edge.
    assert.ok(majorWidth(zoom, 'primary_street') >= 0.45 && majorEdge(zoom, 'primary_street') === 0, `street at ${zoom}`);
    // Secondary roads stay quiet until the basemap's own zoom 9 edge.
    assert.ok(majorWidth(zoom, 'secondary') < majorWidth(zoom, 'primary'), `secondary below primary at ${zoom}`);
  }
  // In town, primary roads go back to being a step below highways, counting the edges only a highway keeps.
  assert.ok(majorWidth(14, 'primary') < majorWidth(14, 'trunk') + 2);
});

test('sidewalks are slabs and footpaths dotted bands, under the buildings, and under the roads until close in', () => {
  for (const theme of ['light', 'dark'] as const) {
    const native = mapStyle(theme, { lazyDetails: false });
    const nAt = (id: string) => native.layers.findIndex((layer) => layer.id === id);
    for (const id of ['sidewalk_edge', 'roads_other_sidewalk', 'sidewalk_joints']) {
      assert.ok(nAt(id) >= 0 && nAt(id) < nAt('buildings') && nAt(id) < nAt('roads_minor_casing'), id);
      const layer = native.layers[nAt(id)];
      assert.ok(layer.type === 'line');
      // Only sidewalks: crossings are drawn on the road itself.
      const matches = (kind_detail: string) => featureFilter(layer.filter as never, 'layers.' + id + '.filter').filter({ zoom: 18 },
        { type: 2, properties: { kind: 'path', kind_detail } });
      assert.equal(matches('sidewalk'), true);
      assert.equal(matches('crossing'), false);
      assert.equal(matches('footway'), false);
    }
    assert.ok(nAt('sidewalk_edge') < nAt('roads_other_sidewalk') && nAt('roads_other_sidewalk') < nAt('sidewalk_joints'));
    const style = mapStyle(theme);
    const at = (id: string) => style.layers.findIndex((layer) => layer.id === id);
    // The web map draws them as finished shapes: footpaths under the buildings, and sidewalks over every road.
    assert.equal(at('roads_other_sidewalk'), -1);
    assert.ok(at('street_paths') >= 0 && at('street_paths') < at('buildings') && at('street_paths') < at('roads_other'));
    for (const road of ['roads_other', 'roads_minor_service', 'parking_aisles', 'roads_minor', 'roads_highway']) assert.ok(at(road) < at('street_road'), road);
    assert.ok(at('street_cycle_line') > at('street_sidewalk'));
    // Bridge access roads use service width, and bridge paths draw cleanly without dashed blue-grey ladders.
    assert.equal(at('roads_bridges_minor_casing_access'), -1);
    assert.equal(at('roads_bridges_other_sidewalk'), -1);
    assert.ok(at('bridge_sidewalk') > at('roads_bridges_highway'));
    assert.ok(at('bridge_paths') > at('bridge_sidewalk'));
    assert.ok(at('bridge_cycle_line') > at('bridge_paths'));
    const bridgeOther = style.layers[at('roads_bridges_other')];
    assert.ok(bridgeOther.type === 'line' && !bridgeOther.paint?.['line-dasharray']);
    // From the zoom the tiles have their own decks, the basemap's bridges are gone, fills and all.
    const gone = ['roads_bridges_other', 'roads_bridges_minor', 'roads_bridges_highway', 'roads_bridges_minor_casing'];
    assert.deepEqual(gone.map((id) => style.layers[at(id)].maxzoom), [17, 17, 17, 17]);
    // Bridges take the streets' own colour, with a clear butt-capped edge along each side and a soft shadow beneath.
    for (const id of ['roads_bridges_other', 'roads_bridges_minor', 'roads_bridges_link', 'roads_bridges_major', 'roads_bridges_highway']) {
      const shadowId = `${id}_shadow`;
      const casingId = `${id}_casing`;
      const shadow = style.layers[at(shadowId)];
      const casing = style.layers[at(casingId)];
      const fill = style.layers[at(id)];
      assert.ok(shadow?.type === 'line' && shadow.layout?.['line-cap'] === 'butt' && shadow.paint?.['line-blur'], shadowId);
      assert.ok(at('buildings') < at(shadowId) && at(shadowId) < at(casingId) && at(casingId) < at(id), `${shadowId} ordering`);
      assert.ok(casing?.type === 'line' && casing.layout?.['line-cap'] === 'butt' && casing.paint?.['line-opacity'] === 1, casingId);
      assert.ok(JSON.stringify(casing.paint?.['line-color']).includes(mapPalette(theme).streetCloseBridgeCasing), `${casingId} color`);
      assert.ok(fill?.type === 'line' && fill.layout?.['line-cap'] === 'butt', id);
      assert.ok(JSON.stringify(fill.paint?.['line-color']).includes(mapPalette(theme).streetClose), `${id} color`);
    }
    // Tunnels use subtle recessed slate fill with dashed casing close in.
    const tunnelFill = style.layers[at('roads_tunnels_minor')];
    const tunnelCasing = style.layers[at('roads_tunnels_minor_casing')];
    assert.ok(tunnelFill.type === 'line' && tunnelFill.layout?.['line-cap'] === 'butt');
    assert.ok(tunnelCasing.type === 'line' && Array.isArray(tunnelCasing.paint?.['line-dasharray']));
    const footpath = native.layers[nAt('footpath')];
    assert.ok(footpath?.type === 'line' && nAt('footpath') < nAt('footpath_dots_1') && nAt('footpath_dots_1') < nAt('path_surface'));
    const isFootpath = (properties: Record<string, unknown>) => featureFilter(footpath.filter as never, 'layers.footpath.filter')
      .filter({ zoom: 18 }, { type: 2, properties: { kind: 'path', ...properties } });
    for (const kind_detail of ['footway', 'pedestrian']) assert.equal(isFootpath({ kind_detail }), true, kind_detail);
    assert.equal(isFootpath({ kind_detail: 'steps' }), false);
    const steps = native.layers[nAt('footpath_steps')];
    assert.ok(steps?.type === 'line' && steps.layout?.['line-cap'] === 'butt');
    assert.equal(featureFilter(steps.filter as never, 'layers.footpath_steps.filter')
      .filter({ zoom: 18 }, { type: 2, properties: { kind: 'path', kind_detail: 'steps' } }), true);
    assert.equal(isFootpath({ kind_detail: 'footway', name: 'Elbow Promenade' }), true);
    for (const kind_detail of ['cycleway', 'path', 'sidewalk', 'crossing']) assert.equal(isFootpath({ kind_detail }), false, kind_detail);
    assert.equal(isFootpath({ kind_detail: 'footway', is_bridge: true }), false);
  }
});

test('crosswalks are painted as their style says, and unmarked ones only hinted at', () => {
  const layers = mapStyle('light').layers;
  const drawn = (style?: string, kind = 'crossing') => layers.filter((layer) => {
    if (!layer.id.startsWith('street_crossings') || layer.type !== 'line') return false;
    return featureFilter(layer.filter as never, 'layers.crossing.filter').filter({ zoom: 18 },
      { type: 2, properties: { marking: kind, ...(style ? { style } : {}) } });
  }).map((layer) => layer.id.replace('street_crossings', ''));
  assert.deepEqual(drawn('zebra'), ['']);
  assert.deepEqual(drawn('marked'), ['']);
  assert.deepEqual(drawn('lines'), ['_lines_1', '_lines_2']);
  assert.deepEqual(drawn('ladder'), ['', '_lines_1', '_lines_2']);
  assert.deepEqual(drawn('dashes'), ['_dashes_1', '_dashes_2']);
  assert.deepEqual(drawn('dots'), ['_dots_1', '_dots_2']);
  assert.deepEqual(drawn('surface'), ['_surface']);
  assert.deepEqual(drawn('unknown'), ['_plain']);
  // Cells built before styles existed still show their crossings.
  assert.deepEqual(drawn(), ['_plain']);
  assert.deepEqual(drawn('none', 'crossing_unmarked'), ['_unmarked_1', '_unmarked_2']);
});

test('lane lines, turn arrows and crosswalks draw on the road surface, under bridges and names', async () => {
  const { roadPixels18 } = await import('../scripts/prepare-street-markings.mjs');
  const { roadWidth, widthAt } = await server.ssrLoadModule('/src/map-detail.ts') as typeof import('../src/map-detail.ts');
  // The data script draws arrows and crosswalks to the width the style gives each road at zoom 18.
  for (const road of ['local', 'major', 'highway'] as const) assert.equal(roadPixels18[road], widthAt(roadWidth[road], 18));
  const style = mapStyle('light');
  const at = (id: string) => style.layers.findIndex((layer) => layer.id === id);
  for (const id of ['street_lanes_1', 'street_arrows', 'street_crossings']) {
    assert.ok(at(id) > at('roads_highway') && at(id) > at('roads_major') && at(id) > at('roads_minor'), id + ' above roads');
    assert.ok(at(id) < at('roads_bridges_other_casing') && at(id) < at('roads_bridges_highway'), id + ' below bridges');
  }
  // Native style keeps basemap crossings above roads and sidewalks below road fills.
  const native = mapStyle('light', { lazyDetails: false });
  const nAt = (id: string) => native.layers.findIndex((layer) => layer.id === id);
  assert.ok(nAt('roads_crossings') > nAt('roads_highway') && nAt('roads_crossings') < nAt('roads_bridges_highway'));
  assert.ok(nAt('roads_other_sidewalk') < nAt('roads_major'));
  // The lines between lanes share out the road's drawn width: on a four-lane main road, the middle line is on the
  // centre of the road and the others a quarter of its width either side.
  const offset = (line: number) => {
    const layer = style.layers.find(({ id }) => id === 'street_lanes_' + line);
    const value = layer?.type === 'line' ? layer.paint?.['line-offset'] : undefined;
    const parsed = createExpression(value, { type: 'number', 'property-type': 'data-driven', expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
    assert.equal(parsed.result, 'success');
    return (zoom: number, road: string) => (parsed.value as { evaluate: (...args: unknown[]) => number })
      .evaluate({ zoom }, { type: 2, properties: { marking: 'lanes', lanes: 4, road } });
  };
  assert.equal(offset(2)(18, 'major'), 0);
  assert.equal(offset(1)(18, 'major'), -widthAt(roadWidth.major, 18) / 4);
  assert.ok(Math.abs(offset(3)(19, 'highway') - widthAt(roadWidth.highway, 19) / 4) < 0.01);
});

test('very close in, streets are one flat colour with no outline, and crossings without cells are zebra bars', () => {
  for (const theme of ['light', 'dark'] as const) {
    const palette = mapPalette(theme);
    const layers = mapStyle(theme).layers as { id: string; paint?: Record<string, unknown> }[];
    const paint = (id: string) => layers.find((layer) => layer.id === id)!.paint!;
    for (const id of ['roads_minor', 'roads_major', 'roads_highway', 'roads_minor_casing', 'roads_major_casing_late', 'roads_highway_casing_late', 'roads_minor_service']) {
      assert.equal((paint(id)['line-color'] as unknown[]).at(-1), palette.streetClose, id);
    }
    assert.ok(paint('street_crossings')['line-dasharray'], 'zebra bars');
    assert.ok(contrast(palette.streetCloseLabel, palette.streetCloseLabelHalo) >= 4.5);
  }
});

test('a map in another language is valid, draws its names and shortens only English street words', () => {
  const style = mapStyle('light', { language: 'fr' });
  assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
  const roads = style.layers.find((layer) => layer.id === 'roads_labels_minor') as { layout: { 'text-field': unknown } };
  const parsed = createExpression(roads.layout['text-field'], { type: 'formatted', 'property-type': 'data-driven', expression: { parameters: ['zoom', 'feature'] } } as never);
  assert.equal(parsed.result, 'success', JSON.stringify(parsed.value));
  if (parsed.result !== 'success') return;
  const label = (properties: Record<string, string>) => String(parsed.value.evaluate({ zoom: 16 }, { type: 'LineString', properties } as never)).trim();
  assert.equal(label({ name: 'Rue Saint-Denis', 'name:fr': 'Rue Saint-Denis', 'name:en': 'Saint Denis Street' }), 'Rue Saint-Denis');
  assert.equal(label({ name: '53 Street NW', 'name:en': '53 Street NW' }), '53 St NW');
  assert.equal(label({ name: 'Place Street', 'name:fr': 'Rue de la Place Street' }), 'Rue de la Place Street');
});

test('railway track is a pale hairline with ticks close in, and yards wait until then', () => {
  for (const theme of ['light', 'dark'] as const) {
    const layers = mapStyle(theme).layers as { id: string; minzoom?: number; filter?: never; paint?: Record<string, unknown> }[];
    const [rail, ticks] = ['roads_rail', 'roads_rail_ticks'].map((id) => layers.find((layer) => layer.id === id)!);
    assert.equal(rail.paint?.['line-width'], 1);
    assert.ok(ticks.minzoom! > rail.minzoom!);
    assert.ok(contrast(mapPalette(theme).railway, mapPalette(theme).background) < 1.7);
    const { filter } = featureFilter(rail.filter!, 'layers[0].filter');
    const draws = (zoom: number, properties: Record<string, string>) => filter({ zoom } as never, { type: 2, properties } as never);
    assert.equal(draws(13, { kind: 'rail' }), true);
    assert.equal(draws(13, { kind: 'rail', service: 'yard' }), false);
    assert.equal(draws(14, { kind: 'rail', service: 'yard' }), true);
  }
});

test('an underground station or car park mapped as a building does not cover the streets', () => {
  for (const id of ['buildings', 'building_parts']) {
    const layer = mapStyle('light').layers.find((candidate) => candidate.id === id) as { filter: never };
    const { filter } = featureFilter(layer.filter, 'filter');
    const draws = (properties: Record<string, unknown>) =>
      filter({ zoom: 17 } as never, { type: 3, properties: { kind: id === 'buildings' ? 'building' : 'building_part', ...properties } } as never);
    assert.deepEqual([{}, { layer: 0 }, { layer: 1 }, { layer: -1 }].map(draws), [true, true, true, false], id);
  }
});

test('underground rail tunnels and subways never draw on the surface, while elevated and surface lines stay visible', () => {
  const layers = mapStyle('light').layers;
  const draws = (id: string, zoom: number, properties: Record<string, unknown>) =>
    featureFilter((layers.find((layer) => layer.id === id) as { filter: never }).filter, 'filter')
      .filter({ zoom } as never, { type: 2, properties: { kind: 'rail', ...properties } } as never);
  for (const zoom of [12, 14, 18]) {
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'subway', is_tunnel: true }), false);
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'subway' }), false);
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'subway', is_bridge: true }), true);
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'light_rail' }), true);
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'rail', is_tunnel: true }), false);
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'rail', layer: -1 }), false);
    assert.equal(draws('roads_rail', zoom, { kind_detail: 'rail' }), true);
    assert.equal(draws('roads_rail_ticks', zoom, { kind_detail: 'rail', is_tunnel: true }), false);
    assert.equal(draws('roads_rail_ticks', zoom, { kind_detail: 'subway' }), false);
  }
});

test('a track shows over the roads it crosses further out, and lies under its bed close in', () => {
  const layers = mapStyle('light').layers;
  const at = (id: string) => layers.findIndex((layer) => layer.id === id);
  assert.ok(at('roads_rail') < at('street_rail_bed') && at('roads_rail_tram') > at('roads_highway'));
  const { filter } = featureFilter((layers[at('roads_rail_tram')] as { filter: never }).filter, 'filter');
  const draws = (zoom: number, kind_detail: string) => filter({ zoom } as never, { type: 2, properties: { kind: 'rail', kind_detail } } as never);
  assert.deepEqual([draws(16, 'rail'), draws(17, 'rail'), draws(16, 'tram'), draws(17, 'tram')], [true, false, true, true]);
});

test('where main roads cross, a numbered route lies over a pale main street', () => {
  for (const id of ['roads_major', 'roads_bridges_major']) {
    const layer = mapStyle('light').layers.find((candidate) => candidate.id === id)!;
    const key = createExpression((layer.layout as Record<string, unknown>)['line-sort-key'] as never, { type: 'number' } as never);
    assert.equal(key.result, 'success');
    const order = (properties: Record<string, string>) =>
      (key.value as { evaluate(globals: unknown, feature: unknown): number }).evaluate({ zoom: 9 }, { type: 2, properties });
    const [trunk, route, primary, secondary] = [{ kind_detail: 'trunk' }, { kind_detail: 'primary', ref: '7' },
      { kind_detail: 'primary' }, { kind_detail: 'secondary', ref: '7' }].map(order);
    assert.ok(trunk > route && route > primary && primary > secondary, id);
  }
});

test('every kind of path is the same pale band at every zoom, told apart by its width and the mark inside', () => {
  for (const theme of ['light', 'dark'] as const) {
    const { layers } = mapStyle(theme);
    const { footpathBand, footbridgeRail, sidewalkEdge, bikeLaneBand, bikeLaneEdge, bikePath, bikePaint, surfaces } = mapPalette(theme);
    const find = (id: string) => layers.find((layer) => layer.id === id)! as { id: string; filter: never; paint: Record<string, unknown> };
    const width = (id: string, zoom: number, properties: Record<string, unknown>) => {
      const parsed = createExpression(find(id).paint['line-width'] as never, { type: 'number',
        expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
      assert.equal(parsed.result, 'success');
      return Number((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom }, { type: 2, properties }));
    };
    const draws = (id: string, zoom: number, properties: Record<string, unknown>) =>
      featureFilter(find(id).filter, 'filter').filter({ zoom } as never, { type: 2, properties } as never);
    const evaluate = (value: unknown, properties: Record<string, unknown>) => {
      const parsed = createExpression(value as never, { type: 'color',
        expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
      assert.equal(parsed.result, 'success');
      return String((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom: 18 }, { type: 2, properties }));
    };
    const colour = (id: string, properties: Record<string, unknown>) => evaluate(find(id).paint['line-color'], properties);
    const as = (value: string) => evaluate(value, {});
    for (const id of ['far_paths', 'far_bridge_paths']) {
      assert.deepEqual(find(id).paint['line-color'], footpathBand, id);
      assert.deepEqual(find(id + '_edge').paint['line-color'], sidewalkEdge, id);
    }
    // A bike path is road asphalt only where the streets' tiles say it is a lane of a street. Away from one it is a
    // paler path, by what it is made of, and paint that the map says it has shows either way.
    for (const [id, style] of [['street_cycle_paths', 'cycle'], ['bridge_paths', 'cycleway'], ['low_paths', 'cycleway']]) {
      const of = (more: Record<string, unknown>) => colour(id, { style, ...more });
      assert.equal(of({ lane: 'yes' }), as(bikeLaneBand), id);
      assert.equal(of({}), as(bikePath.concrete), id);
      assert.equal(of({ split: 'yes', surface: 'concrete' }), as(bikePath.concrete), id);
      assert.equal(of({ surface: 'asphalt' }), as(bikePath.asphalt), id);
      assert.equal(of({ surface: 'gravel' }), as(surfaces.gravel[0]), id);
      assert.equal(of({ surface: 'gravel', colour: 'red' }), as(bikePaint.red), id);
      assert.equal(colour(id + '_edge', { style, lane: 'yes' }), as(bikeLaneEdge), id);
      assert.equal(colour(id + '_edge', { style }), as(sidewalkEdge), id);
    }
    for (const id of ['bridge_paths', 'low_paths']) {
      assert.equal(colour(id, { style: 'footway' }), as(footpathBand), id);
      assert.equal(colour(id + '_edge', { style: 'footway', rail: '1' }), as(footbridgeRail), id);
    }
    assert.equal(colour('street_paths', { style: 'footway' }), as(footpathBand));
    // The split shows on bridges too.
    assert.equal(draws('bridge_cycle_split', 18, { style: 'split_bridge' }), true);
    assert.equal(draws('low_cycle_split', 18, { style: 'split_low' }), true);
    assert.equal(draws('street_cycle_split', 18, { style: 'split' }), true);
    // No step where the lines give way to the streets' own tiles.
    for (const [kind_detail, style] of [['footway', 'footway'], ['cycleway', 'cycle'], ['path', 'trail']]) {
      assert.ok(Math.abs(width('far_paths', 17, { kind_detail }) - width(style === 'cycle' ? 'street_cycle_paths' : 'street_paths', 17, { style })) < 0.01, kind_detail);
    }
    assert.ok(width('street_paths', 18, { style: 'trail' }) < width('street_cycle_paths', 18, { style: 'cycle' }));
    // Dots are for walking: not on bike paths, nor on steps, which have treads.
    assert.deepEqual(['footway', 'trail', 'cycle', 'steps'].map((style) => draws('street_paths_dots', 18, { style })), [true, true, false, false]);
    assert.equal(draws('street_paths_treads', 18, { style: 'steps' }), true);
    // Passages indoors or underground have none, and small walkways wait until zoom 15.
    const path = (more: Record<string, unknown>) => ({ kind: 'path', ...more });
    assert.equal(draws('far_paths', 15, path({ kind_detail: 'footway' })), true);
    assert.equal(draws('far_paths', 14, path({ kind_detail: 'footway' })), false);
    assert.equal(draws('far_paths', 14, path({ kind_detail: 'cycleway' })), false);
    assert.equal(draws('far_paths', 15, path({ kind_detail: 'cycleway' })), true);
    assert.equal(draws('far_paths', 14, path({ kind_detail: 'footway', name: 'Elbow Promenade' })), true);
    assert.equal(draws('far_paths', 15, path({ kind_detail: 'corridor' })), false);
    assert.equal(draws('far_paths', 15, path({ kind_detail: 'sidewalk' })), false);
    assert.equal(draws('far_paths', 15, path({ kind_detail: 'footway', is_tunnel: true })), false);
  }
});

test('ferry routes are dashed lines under the roads, named close in', () => {
  for (const theme of ['light', 'dark'] as const) {
    const layers = mapStyle(theme).layers as { id: string; minzoom?: number; paint?: Record<string, unknown> }[];
    const at = (id: string) => layers.findIndex((layer) => layer.id === id);
    assert.ok(at('ferry_lines') > at('water') && at('ferry_lines') < at('landuse_pier') && at('ferry_lines') < at('roads_other'));
    assert.ok(layers[at('ferry_lines')].paint?.['line-dasharray']);
    assert.equal(layers[at('ferry_labels')].minzoom, 13);
    // A small step from the water, not a road.
    assert.ok(contrast(mapPalette(theme).ferry, mapPalette(theme).water) >= 1.1);
  }
});

test('a driveway or bus loop named after its station goes unnamed, and real streets keep their names', () => {
  const layer = mapStyle('light').layers.find((l) => l.id === 'roads_labels_minor_access');
  const text = layer?.type === 'symbol' ? layer.layout?.['text-field'] : undefined;
  const parsed = createExpression(text, { type: 'formatted', 'property-type': 'data-driven', expression: { interpolated: false, parameters: ['zoom', 'feature'] } } as never);
  assert.equal(parsed.result, 'success');
  const shown = (name: string, kind_detail: string) => String((parsed.value as { evaluate: (...args: unknown[]) => unknown })
    .evaluate({ zoom: 17 }, { type: 2, properties: { kind: 'minor_road', kind_detail, name } }));
  assert.equal(shown('Riverside LRT Station', 'service'), '');
  assert.equal(shown('Harbour Bus Loop', 'service'), '');
  assert.equal(shown('Station Road', 'service'), 'Station Rd');
  assert.equal(shown('Old Station', 'residential'), 'Old Station');
});

test('the world view names countries in ordinary letters and shows cities at full contrast from zoom 3', () => {
  for (const theme of ['light', 'dark'] as const) {
    const style = mapStyle(theme);
    const layer = (id: string) => style.layers.find((candidate) => candidate.id === id);
    const country = layer('places_country');
    assert.ok(country?.type === 'symbol');
    assert.equal(country.layout?.['text-transform'], 'none');
    const locality = layer('places_locality') as { minzoom?: number; paint?: Record<string, unknown> };
    assert.equal(locality?.minzoom, 3);
    assert.equal(locality?.paint?.['text-opacity'], undefined);
    // The world's colours settle into the town colours by zoom 6.
    const water = layer('water');
    assert.ok(water?.type === 'fill');
    const color = water.paint?.['fill-color'] as unknown[];
    assert.deepEqual(color.slice(3), [4, mapPalette(theme).world_water, 6, mapPalette(theme).water]);
  }
});

test('city overview names neighbourhoods and rivers from zoom 11, and dark mode keeps sidewalks, water labels and addresses legible', async () => {
  const { zoomButtonState } = await server.ssrLoadModule('/src/map-detail.ts') as typeof import('../src/map-detail.ts');
  for (const theme of ['light', 'dark'] as const) {
    const style = mapStyle(theme);
    assert.equal(style.layers.find((layer) => layer.id === 'places_subplace')?.minzoom, 11);
    assert.equal(style.layers.find((layer) => layer.id === 'water_waterway_label')?.minzoom, 11);
  }
  const night = mapPalette('dark');
  assert.ok(contrast(night.address_label, night.buildings) >= 4.5, 'dark address numbers read on buildings');
  assert.ok(contrast(night.sidewalk, night.buildings) >= 1.15, 'dark sidewalks stay distinct from buildings');
  assert.ok(contrast(night.ocean_label, night.water) >= 5.5, 'dark river and lake names read clearly on water');
  assert.deepEqual(zoomButtonState(2, { min: 2, max: 19 }), { canZoomIn: true, canZoomOut: false });
  assert.deepEqual(zoomButtonState(12, { min: 2, max: 19 }), { canZoomIn: true, canZoomOut: true });
  assert.deepEqual(zoomButtonState(19, { min: 2, max: 19 }), { canZoomIn: false, canZoomOut: true });
});

test('the basemap’s own pins and names are the size of Wayline’s, so no pin changes size as one takes over', async () => {
  const { labelSize } = await server.ssrLoadModule('/src/map-pin-layer.ts') as typeof import('../src/map-pin-layer.ts');
  const { poiMarkerHeight, poiMarkerSize } = await server.ssrLoadModule('/src/pin-placement.ts') as typeof import('../src/pin-placement.ts');
  const { poiTileSize } = await server.ssrLoadModule('/src/poi-symbols.ts') as typeof import('../src/poi-symbols.ts');
  const pois = mapStyle('light').layers.find((layer) => layer.id === 'pois') as { layout: Record<string, unknown> };
  assert.equal(pois.layout['text-size'], labelSize(16));
  assert.deepEqual(poiTileSize, { width: poiMarkerSize, height: poiMarkerHeight });
});

test('close in, a link road is as wide as a side street and school grounds are plain land', () => {
  const layers = mapStyle('light').layers;
  const at = (id: string, property: string, zoom: number, properties: Record<string, unknown>) => {
    const layer = layers.find((l) => l.id === id) as { paint: Record<string, unknown> };
    const parsed = createExpression(layer.paint[property], { type: 'number', 'property-type': 'data-driven',
      expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
    assert.equal(parsed.result, 'success');
    return Number((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom }, { type: 2, properties }));
  };
  const side = at('roads_minor', 'line-width', 18, { kind: 'minor_road' });
  for (const id of ['roads_major', 'roads_highway', 'roads_link']) {
    assert.equal(at(id, 'line-width', 18, { kind: 'major_road', kind_detail: 'primary', is_link: true }), side, id);
  }
  assert.ok(at('roads_major', 'line-width', 18, { kind: 'major_road', kind_detail: 'primary' }) > side);
  assert.equal(at('landuse_school', 'fill-opacity', 15, { kind: 'school' }), 1);
  assert.equal(at('landuse_school', 'fill-opacity', 18, { kind: 'school' }), 0);
});

test('close in, buildings are solid, bike paths have a dashed line, and street shapes wait for flat street colour', () => {
  const style = mapStyle('light');
  const layers = style.layers;
  const ids = layers.map((item) => item.id);
  const at = (id: string, property: string, zoom: number, properties: Record<string, unknown> = {}) => {
    const layer = layers.find((item) => item.id === id)!;
    const parsed = createExpression((layer.paint as Record<string, unknown>)[property] as never, { type: 'number',
      expression: { interpolated: true, parameters: ['zoom', 'feature'] } } as never);
    assert.equal(parsed.result, 'success');
    return Number((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom }, { type: 2, properties }));
  };
  assert.equal(at('buildings', 'fill-opacity', 18), 1);
  assert.equal(at('building_parts', 'fill-opacity', 18), 1);
  // Close in, bike paths show on the default map by a dashed line above the streets and under crosswalks and buildings.
  // Further out only the Biking layer marks them.
  assert.ok(!ids.some((id) => /^far_.*cycle_line$/.test(id)));
  const bikeLayer = layers.find((item) => item.id === 'street_cycle_line')!;
  assert.ok(bikeLayer && bikeLayer.type === 'line');
  assert.equal(bikeLayer.layout?.['line-cap'], 'butt');
  assert.ok(Array.isArray(bikeLayer.paint?.['line-dasharray']));
  assert.ok(ids.indexOf('street_cycle_line') > ids.indexOf('roads_highway'));
  assert.ok(ids.indexOf('street_cycle_line') < ids.indexOf('street_crossings'));
  assert.ok(ids.indexOf('street_cycle_line') < ids.indexOf('buildings'));
  assert.equal(bikeLayer.minzoom, 17);
  // Bike lanes are asphalt with a painted edge close in; a path beside a street has its curb, and symbols are painted on it.
  const palette = mapPalette('light');
  for (const [fillId, edgeId] of [['street_cycle_paths', 'street_cycle_paths_edge'], ['bridge_paths', 'bridge_paths_edge']]) {
    const fill = layers.find((item) => item.id === fillId)!;
    const edge = layers.find((item) => item.id === edgeId)!;
    assert.ok(fill.type === 'line' && JSON.stringify(fill.paint?.['line-color']).includes(palette.bikeLaneBand), fillId);
    assert.ok(edge.type === 'line' && JSON.stringify(edge.paint?.['line-color']).includes(palette.bikeLaneEdge), edgeId);
  }
  for (const id of ['street_cycle_paths_edge', 'street_cycle_paths']) {
    assert.ok(ids.indexOf(id) > ids.indexOf('street_road'), id);
    assert.ok(ids.indexOf(id) > ids.indexOf('street_sidewalk'), id);
    assert.ok(ids.indexOf(id) < ids.indexOf('street_cycle_line'), id);
    assert.ok(ids.indexOf(id) < ids.indexOf('street_crossings'), id);
    assert.ok(ids.indexOf(id) < ids.indexOf('buildings'), id);
  }
  const farPaths = layers.find((item) => item.id === 'far_paths')!;
  assert.ok(farPaths.type === 'line' && farPaths.paint?.['line-color'] === palette.footpathBand);
  for (const id of ['street_bike_lanes_colour', 'street_bike_lanes', 'street_bike_lanes_buffer', 'street_cycle_curbs', 'street_cycle_split']) {
    const lane = layers.find((item) => item.id === id)!;
    assert.ok(lane && lane.type === 'line', id);
    assert.equal(lane.minzoom, 17, id);
    assert.ok(ids.indexOf(id) > ids.indexOf('street_road'), id);
    assert.ok(ids.indexOf(id) < ids.indexOf('street_crossings'), id);
    assert.ok(ids.indexOf(id) < ids.indexOf('buildings'), id);
  }
  // The curb is its own line of the tiles, never drawn as the dashed line down a path's middle.
  const curb = { type: 2, properties: { style: 'curb' } } as never;
  for (const [id, shows] of [['street_cycle_curbs', true], ['street_cycle_line', false]] as const) {
    const layer = layers.find((item) => item.id === id) as { filter: never };
    assert.equal(featureFilter(layer.filter, 'filter').filter({ zoom: 18 } as never, curb), shows, id);
  }
  const marks = layers.find((item) => item.id === 'street_cycle_marks')!;
  assert.ok(marks.type === 'symbol' && marks.layout?.['symbol-placement'] === 'line');
});

test('nothing for a covered way is drawn over a building', () => {
  const ids = mapStyle('light').layers.map((layer) => layer.id);
  for (const id of ['roads_minor', 'roads_major', 'far_paths', 'street_cycle_line', 'street_paths', 'roads_tunnels_major']) {
    assert.ok(ids.includes(id), id);
    assert.ok(ids.indexOf(id) < ids.indexOf('buildings'), id);
  }
  assert.ok(ids.indexOf('buildings') < ids.indexOf('roads_bridges_major'));
  for (const id of ['roads_oneway', 'roads_oneway_local', 'roads_labels_major', 'roads_labels_minor']) {
    assert.match(JSON.stringify(mapStyle('light').layers.find((layer) => layer.id === id)), /\["!has","is_tunnel"\]/, id);
  }
});

test('a street’s one-way arrows never show through a bridge over it', () => {
  for (const theme of ['light', 'dark'] as const) {
    const { layers } = mapStyle(theme);
    const at = (id: string) => layers.findIndex((layer) => layer.id === id);
    for (const suffix of ['', '_local', '_access']) {
      const ground = layers[at('roads_oneway' + suffix)];
      const bridge = layers[at(`roads_oneway${suffix}_bridge`)];
      assert.ok(at(ground.id) > at('roads_minor') && at(ground.id) < at('roads_bridges_other_casing'), ground.id);
      assert.ok(at(bridge.id) > at('roads_bridges_highway'), bridge.id);
      assert.match(JSON.stringify(ground), /\["!has","is_bridge"\]/);
      assert.match(JSON.stringify(bridge), /\["has","is_bridge"\]/);
    }
  }
});

test('a parking lot is one surface over the lanes in it, with its spots, lines and signs on top', () => {
  for (const theme of ['light', 'dark'] as const) {
    const { layers } = mapStyle(theme);
    const at = (id: string) => layers.findIndex((layer) => layer.id === id);
    const order = ['parking_aisles', 'parking', 'roads_minor', 'street_road', 'parking_close', 'parking_spots', 'parking_spot_lines',
      'street_sidewalk', 'buildings', 'parking_spot_signs'];
    order.forEach((id, i) => assert.ok(at(id) > (i ? at(order[i - 1]) : -1), id));
    // Every name and pin goes over the signs.
    // Only the ground's one-way arrows lie lower, under the bridges.
    assert.equal(layers.findIndex(({ id, type }) => type === 'symbol' && !id.startsWith('roads_oneway') && id !== 'street_cycle_marks'), at('parking_spot_signs'));
    // A shade off the streets, not their very colour.
    const lot = layers[at('parking_close')];
    assert.ok(lot.type === 'fill');
    const step = contrast(String(lot.paint?.['fill-color']), mapPalette(theme).streetClose);
    assert.ok(step > 1.08 && step < 1.5, `${theme} ${step}`);
    // The phones' map keeps its white lots.
    const phone = mapStyle(theme, { lazyDetails: false }).layers.map((layer) => layer.id);
    assert.ok(phone.includes('parking_hatch') && !phone.includes('parking_spots') && !phone.includes('squares'));
  }
});

test('a square shows what it is paved with, over the paths across it and under sidewalks and buildings', () => {
  const { layers } = mapStyle('light');
  const at = (id: string) => layers.findIndex((layer) => layer.id === id);
  assert.ok(at('street_paths_dots') < at('squares_edge') && at('squares_edge') < at('squares') && at('squares') < at('squares_paving'));
  assert.ok(at('squares_paving') < at('street_sidewalk') && at('squares_paving') < at('buildings'));
  const squares = layers[at('squares')];
  assert.ok(squares.type === 'fill');
  const color = createPropertyExpression(squares.paint!['fill-color'] as never, 'squares.fill-color', latest.paint_fill['fill-color'] as never);
  assert.equal(color.result, 'success');
  const shown = (surface: string) => String((color.value as { evaluate: (...args: unknown[]) => unknown })
    .evaluate({ zoom: 18 }, { type: 3, properties: { style: surface } }));
  assert.notEqual(shown('brick'), shown('stone'));
});

test("the basemap's lines stay inside the streets' tiles, which curve where they have corners", () => {
  const widthOf = (lazyDetails: boolean, id: string, zoom: number) => {
    const layer = mapStyle('light', { lazyDetails }).layers.find((item) => item.id === id)!;
    const parsed = createExpression((layer.paint as Record<string, unknown>)['line-width'] as never, 'line-width');
    assert.equal(parsed.result, 'success', id);
    return (parsed.value as { evaluate: (globals: object, feature: object) => number })
      .evaluate({ zoom }, { type: 2, properties: { kind_detail: 'secondary' } });
  };
  for (const id of ['roads_minor', 'roads_link', 'roads_major', 'roads_highway', 'roads_other', 'roads_minor_service',
    'roads_bridges_minor', 'roads_bridges_major']) {
    for (const [zoom, share] of [[16, 1], [16.9, 1], [17, 0.7], [18.5, 0.7], [20, 0.7]]) {
      assert.ok(Math.abs(widthOf(true, id, zoom) / widthOf(false, id, zoom) - share) < 0.01, `${id} at ${zoom}`);
    }
  }
});

test('the web map fills paved squares over the zoomed-out paths, and the phones keep their order', () => {
  const at = (lazyDetails: boolean, id: string) => mapStyle('light', { lazyDetails }).layers.findIndex((layer) => layer.id === id);
  assert.ok(at(true, 'landuse_pedestrian') > at(true, 'far_paths'));
  assert.ok(at(true, 'square_paths') > at(true, 'squares'));
  // A path of its own surface shows over a plain pedestrian area.
  assert.ok(at(true, 'path_surface') > at(true, 'landuse_pedestrian'));
  // Close in, the names of paths follow the lines that are drawn.
  assert.ok(at(true, 'roads_labels_minor_trail_close') >= 0);
  assert.equal(at(false, 'roads_labels_minor_trail_close'), -1);
  assert.equal(at(false, 'square_paths'), -1);
  assert.ok(at(false, 'landuse_pedestrian') < at(false, 'buildings'));
});

test('a crossing with no paint is marked faintly, close in', () => {
  for (const lazyDetails of [true, false]) {
    const layers = mapStyle('light', { lazyDetails }).layers;
    const painted = layers.find((layer) => layer.id === 'street_crossings');
    const unmarked = layers.filter((layer) => layer.id.startsWith('street_crossings_unmarked'));
    assert.equal(unmarked.length, 2);
    for (const layer of unmarked) {
      assert.ok(layer.type === 'line' && painted?.type === 'line');
      assert.ok((layer.minzoom ?? 0) > (painted.minzoom ?? 0));
      assert.ok(Number(layer.paint?.['line-opacity']) < Number(painted.paint?.['line-opacity']) / 2);
    }
  }
});

test('a path with a surface is drawn once, on the shape the street tiles give it', () => {
  const web = mapStyle('light').layers.filter((layer) => layer.id.startsWith('path_surface'));
  assert.ok(web.length > 1);
  for (const layer of web) {
    assert.ok(layer.type === 'line' && layer.source === 'streets' && layer['source-layer'] === 'path', layer.id);
  }
});

test('close in, a name or arrow on a bridge is placed before the ground that bridges hide is held clear', () => {
  const { layers } = mapStyle('light');
  // MapLibre places the layers on top first.
  const at = (id: string) => layers.findIndex((layer) => layer.id === id);
  const clear = at('names_clear_under');
  for (const id of ['roads_labels_major', 'roads_labels_major_highway', 'roads_labels_minor', 'roads_labels_minor_trail_close']) {
    assert.ok(at(`${id}_bridge`) > clear, `${id}_bridge`);
  }
  assert.ok(at('roads_oneway_bridge') > clear);
  // The ground's names come after it, and places before it, so it never moves one.
  for (const id of ['roads_labels_major_close', 'roads_labels_major_highway_close', 'roads_labels_minor', 'roads_labels_minor_trail_close']) {
    assert.ok(at(id) >= 0 && at(id) < clear, id);
  }
  assert.ok(at('pois') > clear);
});

test('the web map draws its own one-way arrows, and the native apps keep the basemap sprite arrow', () => {
  const arrows = (webPins: boolean) => mapStyle('light', { webPins }).layers
    .filter((layer) => layer.type === 'symbol' && layer.id.startsWith('roads_oneway'))
    .map((layer) => layer.type === 'symbol' ? layer.layout?.['icon-image'] : undefined);
  assert.deepEqual([...new Set(arrows(true))], ['wayline-oneway-arrow']);
  assert.deepEqual([...new Set(arrows(false))], ['arrow']);
});

test('painted crosswalk blockers read street tiles and place ahead of street names', () => {
  const layers = mapStyle('light').layers;
  const index = (id: string) => layers.findIndex((layer) => layer.id === id);
  const blocker = layers[index('arrows_clear_crossings')];
  assert.ok(blocker?.type === 'symbol');
  assert.equal(blocker.source, 'streets');
  assert.equal(blocker['source-layer'], 'crossing');
  assert.equal(blocker.minzoom, 17);
  assert.ok(index('arrows_clear_crossings') > index('roads_labels_major'));
  assert.ok(index('arrows_clear_crossings') > index('roads_labels_minor'));
  assert.ok(index('arrows_clear_crossings') < index('traffic_signals'));
});

test('national parks show in green, major parks outrank minor interior POIs, and city labels step aside for downtown streets', () => {
  const style = mapStyle('light');
  const pois = style.layers.find((layer) => layer.id === 'pois') as { filter: never; layout: Record<string, unknown> };
  const { filter } = featureFilter(pois.filter, 'layers.pois.filter');
  const shows = (zoom: number, properties: Record<string, unknown>) =>
    filter({ zoom } as never, { type: 1, properties: { min_zoom: 6, ...properties } } as never);
  assert.equal(shows(6, { kind: 'national_park', name: 'Banff National Park' }), true);
  assert.equal(shows(12, { kind: 'park', name: 'Central Park', min_zoom: 12 }), true);
  assert.equal(shows(12, { kind: 'zoo', name: 'Children Zoo', min_zoom: 12 }), false);
  assert.equal(shows(15, { kind: 'artwork', name: 'Statue', min_zoom: 14 }), false);
  const sort = createExpression(pois.layout['symbol-sort-key'] as never, { type: 'number' } as never);
  assert.equal(sort.result, 'success');
  const rank = (kind: string, min_zoom = 14) =>
    Number((sort.value as { evaluate(g: unknown, f: unknown): number }).evaluate({ zoom: 15 }, { type: 1, properties: { kind, min_zoom } }));
  assert.ok(rank('park') < rank('restaurant') && rank('restaurant') < rank('zoo'));
  assert.ok(rank('station') < rank('artwork'));
  assert.equal(style.layers.find((layer) => layer.id === 'places_locality')?.maxzoom, 13.5);
});

test('at zoom 6, where the basemap numbers no road, shields come from the main roads archive', async () => {
  const { provinceShieldLayer } = await server.ssrLoadModule('/src/map-style-layers.ts') as typeof import('../src/map-style-layers');
  const basemap = mapStyle('light').layers.find((layer) => layer.id === 'roads_shields') as Parameters<typeof provinceShieldLayer>[0];
  const shields = provinceShieldLayer(basemap, 'main-roads');
  assert.deepEqual([shields.source, shields['source-layer'], shields.minzoom, shields.maxzoom], ['main-roads', 'shields', 6, 7]);
  const { filter } = featureFilter(shields.filter as never, 'layers.roads_shields_province.filter');
  const shows = (properties: Record<string, unknown>) => filter({ zoom: 6 } as never, { type: 2, properties } as never);
  assert.deepEqual([shows({ shield_text: '1A' }), shows({})], [true, false]);
  // Where they compete, a motorway's number goes first however high it is.
  const key = createExpression((shields.layout as Record<string, unknown>)['symbol-sort-key'] as never, { type: 'number' } as never);
  assert.equal(key.result, 'success');
  const order = (kind: string, shield_text: string) =>
    (key.value as { evaluate: (...args: unknown[]) => number }).evaluate({ zoom: 6 }, { type: 2, properties: { kind, shield_text } });
  assert.ok(order('highway', '95') < order('major_road', '1'));
  assert.ok(order('highway', '1') < order('highway', '95') && order('major_road', '1') < order('major_road', '9'));
});

test('overview highways tier motorways above trunks, place regions ahead of cities, and show clean numeric shields from zoom 6', () => {
  const style = mapStyle('light');
  const index = (id: string) => style.layers.findIndex((layer) => layer.id === id);
  assert.ok(index('places_country') > index('places_region') && index('places_region') > index('places_locality'));
  assert.ok(index('traffic_signals') > index('places_country'));
  assert.equal(style.layers[index('places_region')].maxzoom, 8);
  const shields = style.layers[index('roads_shields')] as { minzoom?: number; filter: never };
  assert.equal(shields.minzoom, 6);
  const { filter } = featureFilter(shields.filter, 'layers.roads_shields.filter');
  const shows = (zoom: number, properties: Record<string, unknown>) =>
    filter({ zoom } as never, { type: 2, properties } as never);
  assert.equal(shows(6, { kind: 'highway', shield_text: '95' }), true);
  assert.equal(shows(6, { kind: 'major_road', kind_detail: 'trunk', shield_text: '1' }), true);
  assert.equal(shows(6, { kind: 'major_road', kind_detail: 'primary', shield_text: '7' }), false);
  assert.equal(shows(8, { kind: 'major_road', kind_detail: 'primary', shield_text: '7' }), true);
  assert.equal(shows(8, { kind: 'highway', shield_text: 'M' }), false);
  assert.equal(shows(8, { kind: 'major_road', shield_text: 'HR' }), false);
  assert.equal(shows(8, { kind: 'highway', shield_text: '80E' }), true);
  const locality = style.layers[index('places_locality')] as { layout: Record<string, unknown> };
  const sort = createExpression(locality.layout['symbol-sort-key'] as never, { type: 'number' } as never);
  assert.equal(sort.result, 'success');
  const rank = (population_rank: number) =>
    Number((sort.value as { evaluate(g: unknown, f: unknown): number }).evaluate({ zoom: 8 }, { type: 1, properties: { population_rank } }));
  assert.ok(rank(12) < rank(8));
});

test('a route shield or bike symbol from below a bridge stays off its deck', () => {
  const { layers } = mapStyle('light');
  const at = (id: string) => layers.findIndex((layer) => layer.id === id);
  // MapLibre places from the top of the stack first, and what is placed first keeps its place.
  const boxes = at('names_clear_under');
  assert.ok(boxes >= 0);
  assert.ok(at('roads_shields_bridge') > boxes);
  assert.ok(at('roads_shields_close') < boxes);
  // The symbols are drawn before every kind of bridge, as paint on the ground is, and over the ground's paths.
  const full = mapStyle('light', { lazyDetails: true }).layers.map((layer) => layer.id);
  for (const id of ['street_rail_bridge_edge', 'roads_bridges_major', 'street_bridge_0', 'bridge_paths', 'buildings']) {
    assert.ok(full.indexOf(id) >= 0 && full.indexOf('street_cycle_marks') < full.indexOf(id), id);
  }
  assert.ok(at('street_cycle_marks') > at('street_crossings'));
  const shows = (id: string, properties: Record<string, unknown>) => {
    const layer = layers[at(id)] as { filter: never };
    const road = { type: 2, properties: { kind: 'highway', shield_text: '99', ...properties } } as never;
    return featureFilter(layer.filter, 'filter').filter({ zoom: 18 } as never, road);
  };
  for (const id of ['roads_shields', 'roads_shields_close']) assert.deepEqual([shows(id, {}), shows(id, { is_bridge: true })], [true, false], id);
  assert.deepEqual([shows('roads_shields_bridge', {}), shows('roads_shields_bridge', { is_bridge: true })], [false, true]);
});
