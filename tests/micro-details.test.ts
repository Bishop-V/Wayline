import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createPropertyExpression, latest, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { createServer, type ViteDevServer } from 'vite';

let server: ViteDevServer;
let mapStyle: typeof import('../src/map-style.ts').mapStyle;
let micro: typeof import('../src/micro-details.ts');

before(async () => {
  (globalThis as { document?: unknown }).document ??= { baseURI: 'http://localhost/' };
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'silent',
    server: { middlewareMode: true },
  });
  ({ mapStyle } = await server.ssrLoadModule('/src/map-style.ts'));
  micro = await server.ssrLoadModule('/src/micro-details.ts');
});
after(() => server.close());

/** Minimal Canvas 2D recording stub so we can verify every icon draws cleanly without a browser. */
function fakeCanvasContext() {
  let draws = 0;
  const noop = () => {};
  const ctx: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    beginPath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    arcTo: noop,
    quadraticCurveTo: noop,
    closePath: noop,
    save: noop,
    restore: noop,
    fill: () => { draws++; },
    stroke: () => { draws++; },
  };
  return { ctx: ctx as unknown as import('../src/micro-details.ts').MicroDrawing, draws: () => draws };
}

function expectedImageIds(theme: 'light' | 'dark'): Set<string> {
  const ids = new Set<string>();
  for (const kind of micro.manholeKinds) {
    for (const shape of micro.manholeShapes) ids.add(micro.manholeImageId(kind, shape));
  }
  for (const material of micro.planterMaterials) {
    for (const plant of micro.planterPlants) {
      for (const shape of micro.planterShapes) ids.add(micro.planterImageId(material, plant, shape));
    }
  }
  ids.add(micro.planterSprigImageId('flowers'));
  ids.add(micro.planterSprigImageId('tree'));
  for (const variant of micro.fountainVariants) {
    ids.add(micro.fountainImageId(variant, false));
    if (theme === 'dark' && variant !== 'dry') ids.add(micro.fountainImageId(variant, true));
  }
  ids.add(micro.fountainSprayImageId(false));
  if (theme === 'dark') ids.add(micro.fountainSprayImageId(true));
  for (const style of micro.bikeStyles) {
    ids.add(micro.bikeParkingImageId(style, false));
    if (['stands', 'wall_loops', 'two_tier', 'cargo'].includes(style)) {
      ids.add(micro.bikeParkingImageId(style, true));
    }
  }
  return ids;
}

test('every micro-detail drawing routine renders primitives in both light and dark themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const kind of micro.manholeKinds) {
      for (const shape of micro.manholeShapes) {
        const { ctx, draws } = fakeCanvasContext();
        micro.drawManhole(ctx, kind, shape, theme);
        assert.ok(draws() > 0, `manhole ${kind}-${shape} (${theme})`);
      }
    }
    for (const material of micro.planterMaterials) {
      for (const plant of micro.planterPlants) {
        for (const shape of micro.planterShapes) {
          const { ctx, draws } = fakeCanvasContext();
          micro.drawPlanter(ctx, material, plant, shape, theme);
          assert.ok(draws() > 0, `planter ${material}-${plant}-${shape} (${theme})`);
        }
      }
    }
    for (const plant of ['flowers', 'tree'] as const) {
      const { ctx, draws } = fakeCanvasContext();
      micro.drawPlanterSprig(ctx, plant, theme);
      assert.ok(draws() > 0, `planter sprig ${plant} (${theme})`);
    }
    for (const variant of micro.fountainVariants) {
      for (const lit of [false, true]) {
        const { ctx, draws } = fakeCanvasContext();
        micro.drawFountain(ctx, variant, lit, theme);
        assert.ok(draws() > 0, `fountain ${variant} lit=${lit} (${theme})`);
      }
    }
    for (const lit of [false, true]) {
      const { ctx, draws } = fakeCanvasContext();
      micro.drawFountainSpray(ctx, lit, theme);
      assert.ok(draws() > 0, `fountain spray lit=${lit} (${theme})`);
    }
    for (const style of micro.bikeStyles) {
      for (const covered of [false, true]) {
        const { ctx, draws } = fakeCanvasContext();
        micro.drawBikeParking(ctx, style, covered, theme);
        assert.ok(draws() > 0, `bike ${style} covered=${covered} (${theme})`);
      }
    }
  }
});

test('all symbol icon-image expressions resolve to registered image IDs across tag combinations', () => {
  const geomType: Record<string, number> = { Point: 1, LineString: 2, Polygon: 3 };
  for (const theme of ['light', 'dark'] as const) {
    const valid = expectedImageIds(theme);
    const layers = micro.microDetailSymbolLayers(theme);
    const byId = new Map(layers.map((layer) => [layer.id, layer]));

    const evalIcon = (layerId: string, type: 'Point' | 'LineString' | 'Polygon', properties: Record<string, unknown>, zoom = 19) => {
      const layer = byId.get(layerId);
      assert.ok(layer && layer.type === 'symbol', `missing symbol layer ${layerId}`);
      const expr = layer.layout?.['icon-image'];
      const parsed = createPropertyExpression(expr, `${layerId}.icon-image`, latest.layout_symbol['icon-image'] as never);
      assert.equal(parsed.result, 'success', `${layerId} icon-image expression failed`);
      return String((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom }, { type: geomType[type], properties }));
    };

    for (const kind of [undefined, ...micro.manholeKinds]) {
      for (const shape of [undefined, 'round', 'square']) {
        const id = evalIcon('micro_manholes', 'Point', { micro: 'manhole', ...(kind ? { kind } : {}), ...(shape ? { shape } : {}) });
        assert.ok(valid.has(id), `unknown manhole image ${id} (${theme})`);
      }
    }

    for (const material of [undefined, ...micro.planterMaterials]) {
      for (const plant of [undefined, ...micro.planterPlants]) {
        for (const shape of [undefined, 'round', 'box']) {
          const id = evalIcon('micro_planters', 'Point', { micro: 'planter', ...(material ? { material } : {}), ...(plant ? { plant } : {}), ...(shape ? { shape } : {}) });
          assert.ok(valid.has(id), `unknown planter image ${id} (${theme})`);
        }
      }
    }
    for (const plant of ['flowers', 'tree'] as const) {
      const id = evalIcon('micro_planters', 'Polygon', { micro: 'planter', plant });
      assert.ok(valid.has(id), `unknown planter sprig ${id} (${theme})`);
    }

    for (const style of [undefined, 'classic', 'tiered', 'splash', 'drinking', 'wall', 'dry']) {
      for (const shape of [undefined, 'round', 'square']) {
        for (const lit of [false, true]) {
          const id = evalIcon('micro_fountains', 'Point', { micro: 'fountain', ...(style ? { style } : {}), ...(shape ? { shape } : {}), lit });
          assert.ok(valid.has(id), `unknown fountain image ${id} (${theme})`);
        }
      }
    }
    for (const lit of [false, true]) {
      const id = evalIcon('micro_fountains', 'Polygon', { micro: 'fountain', lit });
      assert.ok(valid.has(id), `unknown fountain spray ${id} (${theme})`);
    }

    for (const style of [undefined, ...micro.bikeStyles]) {
      for (const covered of [false, true]) {
        const id = evalIcon('micro_bike_parking', 'Point', { micro: 'bicycle_parking', ...(style ? { style } : {}), covered });
        assert.ok(valid.has(id), `unknown bike image ${id} (${theme})`);
      }
    }

    // Bike capacity bucket scaling works inside zoom interpolate stops.
    const bikeLayer = byId.get('micro_bike_parking');
    assert.ok(bikeLayer && bikeLayer.type === 'symbol');
    const sizeParsed = createPropertyExpression(bikeLayer.layout?.['icon-size'], 'micro_bike_parking.icon-size', latest.layout_symbol['icon-size'] as never);
    assert.equal(sizeParsed.result, 'success');
    const evalSize = (size?: string) => Number((sizeParsed.value as { evaluate: (...args: unknown[]) => unknown })
      .evaluate({ zoom: 18.5 }, { type: 1, properties: { micro: 'bicycle_parking', ...(size ? { size } : {}) } }));
    assert.ok(evalSize('l') > evalSize('m') && evalSize('m') > evalSize());
  }
});

test('mapStyle includes micro-details below labels and omits them when lazyDetails is false', () => {
  for (const theme of ['light', 'dark'] as const) {
    const style = mapStyle(theme);
    assert.deepEqual(validateStyleMin(style).map(({ message }) => message), []);
    assert.ok(micro.microDetailsSource in style.sources);

    const ids = style.layers.map((layer) => layer.id);
    const index = (id: string) => {
      const at = ids.indexOf(id);
      assert.notEqual(at, -1, `missing layer ${id}`);
      return at;
    };

    // Ground layers sit above street sidewalks and below buildings and bridges.
    for (const id of [
      'micro_bike_parking_area', 'micro_bike_parking_area_edge', 'micro_bike_parking_line',
      'micro_planters_area', 'micro_planters_area_edge', 'micro_planters_line_edge', 'micro_planters_line',
      'micro_fountains_area', 'micro_fountains_area_edge',
    ]) {
      assert.ok(index(id) > index('street_sidewalk'), `${id} above street_sidewalk`);
      assert.ok(index(id) < index('buildings'), `${id} below buildings`);
    }

    // Symbol layers sit at the very bottom of the symbol stack and never displace labels.
    const firstSymbol = style.layers.findIndex(({ type }) => type === 'symbol');
    for (const id of ['micro_manholes', 'micro_planters', 'micro_fountains', 'micro_bike_parking']) {
      const at = index(id);
      const layer = style.layers[at];
      assert.ok(at >= firstSymbol, `${id} is a symbol layer`);
      assert.ok(at < index('roads_labels_minor'), `${id} placed after minor street labels`);
      assert.ok(at < index('pois'), `${id} placed after POIs`);
      assert.ok(at < index('restrooms'), `${id} placed after restrooms`);
      assert.ok(at < index('traffic_signals'), `${id} placed after traffic signals`);
      assert.ok(!layer.layout?.['icon-ignore-placement'], `${id} does not ignore placement`);
      assert.equal(layer.type === 'symbol' && layer.layout?.['icon-allow-overlap'], false, `${id} avoids overlapping itself`);
    }

    const native = mapStyle(theme, { lazyDetails: false });
    assert.ok(!(micro.microDetailsSource in native.sources));
    assert.ok(!native.layers.some((layer) => layer.id.startsWith('micro_')));
  }
});
