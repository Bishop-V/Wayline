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
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
    beginPath: noop, moveTo: noop, lineTo: noop, arc: noop, arcTo: noop,
    quadraticCurveTo: noop, closePath: noop, save: noop, restore: noop,
    fill: () => { draws++; },
    stroke: () => { draws++; },
  };
  return { ctx: ctx as unknown as import('../src/micro-details.ts').MicroDrawing, draws: () => draws };
}

const geomTypes = { Point: 1, LineString: 2, Polygon: 3 } as const;

function manholeIds(): string[] {
  return micro.manholeKinds.flatMap((kind) =>
    micro.manholeShapes.map((shape) => micro.manholeImageId(kind, shape)));
}

function planterIds(): string[] {
  const potted = micro.planterMaterials.flatMap((material) =>
    micro.planterPlants.flatMap((plant) =>
      micro.planterShapes.map((shape) => micro.planterImageId(material, plant, shape))));
  return [...potted, micro.planterSprigImageId('flowers'), micro.planterSprigImageId('tree')];
}

function fountainIds(theme: 'light' | 'dark'): string[] {
  const base = micro.fountainVariants.map((variant) => micro.fountainImageId(variant, false));
  const lit = theme === 'dark'
    ? micro.fountainVariants.filter((variant) => variant !== 'dry').map((variant) => micro.fountainImageId(variant, true))
    : [];
  const sprays = theme === 'dark'
    ? [micro.fountainSprayImageId(false), micro.fountainSprayImageId(true)]
    : [micro.fountainSprayImageId(false)];
  return [...base, ...lit, ...sprays];
}

function bikeIds(): string[] {
  const coverable = ['stands', 'wall_loops', 'two_tier', 'cargo'];
  const base = micro.bikeStyles.map((style) => micro.bikeParkingImageId(style, false));
  const covered = micro.bikeStyles.filter((style) => coverable.includes(style))
    .map((style) => micro.bikeParkingImageId(style, true));
  return [...base, ...covered];
}

function speedBumpIds(): string[] {
  return micro.speedBumpStyles.map((style) => micro.speedBumpImageId(style));
}

function expectedImageIds(theme: 'light' | 'dark'): Set<string> {
  return new Set([...manholeIds(), ...planterIds(), ...fountainIds(theme), ...bikeIds(), ...speedBumpIds()]);
}

function evalIcon(
  theme: 'light' | 'dark',
  layerId: string,
  type: keyof typeof geomTypes,
  properties: Record<string, unknown>,
  zoom = 19,
): string {
  const layer = micro.microDetailSymbolLayers(theme).find((item) => item.id === layerId);
  assert.ok(layer && layer.type === 'symbol', `missing symbol layer ${layerId}`);
  const parsed = createPropertyExpression(layer.layout?.['icon-image'], `${layerId}.icon-image`, latest.layout_symbol['icon-image'] as never);
  assert.equal(parsed.result, 'success', `${layerId} icon-image expression failed`);
  return String((parsed.value as { evaluate: (...args: unknown[]) => unknown }).evaluate({ zoom }, { type: geomTypes[type], properties }));
}

function assertDrawn(label: string, draw: (ctx: import('../src/micro-details.ts').MicroDrawing) => void) {
  const { ctx, draws } = fakeCanvasContext();
  draw(ctx);
  assert.ok(draws() > 0, label);
}

test('manhole and planter drawing routines render in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const kind of micro.manholeKinds) {
      for (const shape of micro.manholeShapes) {
        assertDrawn(`manhole ${kind}-${shape} (${theme})`, (ctx) => micro.drawManhole(ctx, kind, shape, theme));
      }
    }
    for (const material of micro.planterMaterials) {
      for (const plant of micro.planterPlants) {
        for (const shape of micro.planterShapes) {
          assertDrawn(`planter ${material}-${plant}-${shape} (${theme})`, (ctx) => micro.drawPlanter(ctx, material, plant, shape, theme));
        }
      }
    }
    assertDrawn(`sprig flowers (${theme})`, (ctx) => micro.drawPlanterSprig(ctx, 'flowers', theme));
    assertDrawn(`sprig tree (${theme})`, (ctx) => micro.drawPlanterSprig(ctx, 'tree', theme));
  }
});

test('fountain and bike parking drawing routines render in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    for (const variant of micro.fountainVariants) {
      assertDrawn(`fountain ${variant} (${theme})`, (ctx) => micro.drawFountain(ctx, variant, false, theme));
      assertDrawn(`fountain ${variant} lit (${theme})`, (ctx) => micro.drawFountain(ctx, variant, true, theme));
    }
    assertDrawn(`spray (${theme})`, (ctx) => micro.drawFountainSpray(ctx, false, theme));
    assertDrawn(`spray lit (${theme})`, (ctx) => micro.drawFountainSpray(ctx, true, theme));
    for (const style of micro.bikeStyles) {
      assertDrawn(`bike ${style} (${theme})`, (ctx) => micro.drawBikeParking(ctx, style, false, theme));
      assertDrawn(`bike ${style} covered (${theme})`, (ctx) => micro.drawBikeParking(ctx, style, true, theme));
    }
  }
});

test('manhole and planter icon-image expressions resolve to registered IDs', () => {
  for (const theme of ['light', 'dark'] as const) {
    const valid = expectedImageIds(theme);
    for (const kind of [undefined, ...micro.manholeKinds]) {
      for (const shape of [undefined, 'round', 'square']) {
        assert.ok(valid.has(evalIcon(theme, 'micro_manholes', 'Point', { micro: 'manhole', kind, shape })));
      }
    }
    for (const material of [undefined, ...micro.planterMaterials]) {
      for (const plant of [undefined, ...micro.planterPlants]) {
        for (const shape of [undefined, 'round', 'box']) {
          assert.ok(valid.has(evalIcon(theme, 'micro_planters', 'Point', { micro: 'planter', material, plant, shape })));
        }
      }
    }
    assert.ok(valid.has(evalIcon(theme, 'micro_planters', 'Polygon', { micro: 'planter', plant: 'flowers' })));
    assert.ok(valid.has(evalIcon(theme, 'micro_planters', 'Polygon', { micro: 'planter', plant: 'tree' })));
  }
});

test('fountain and bike parking icon-image expressions resolve and scale by capacity', () => {
  for (const theme of ['light', 'dark'] as const) {
    const valid = expectedImageIds(theme);
    for (const style of [undefined, 'classic', 'tiered', 'splash', 'drinking', 'wall', 'dry']) {
      for (const shape of [undefined, 'round', 'square']) {
        assert.ok(valid.has(evalIcon(theme, 'micro_fountains', 'Point', { micro: 'fountain', style, shape, lit: false })));
        assert.ok(valid.has(evalIcon(theme, 'micro_fountains', 'Point', { micro: 'fountain', style, shape, lit: true })));
      }
    }
    assert.ok(valid.has(evalIcon(theme, 'micro_fountains', 'Polygon', { micro: 'fountain', lit: true })));
    for (const style of [undefined, ...micro.bikeStyles]) {
      assert.ok(valid.has(evalIcon(theme, 'micro_bike_parking', 'Point', { micro: 'bicycle_parking', style, covered: false })));
      assert.ok(valid.has(evalIcon(theme, 'micro_bike_parking', 'Point', { micro: 'bicycle_parking', style, covered: true })));
    }
    const bikeLayer = micro.microDetailSymbolLayers(theme).find((item) => item.id === 'micro_bike_parking');
    assert.ok(bikeLayer && bikeLayer.type === 'symbol');
    const sizeParsed = createPropertyExpression(bikeLayer.layout?.['icon-size'], 'micro_bike_parking.icon-size', latest.layout_symbol['icon-size'] as never);
    assert.equal(sizeParsed.result, 'success');
    const evalSize = (size?: string) => Number((sizeParsed.value as { evaluate: (...args: unknown[]) => unknown })
      .evaluate({ zoom: 18.5 }, { type: 1, properties: { micro: 'bicycle_parking', ...(size ? { size } : {}) } }));
    assert.ok(evalSize('l') > evalSize('m') && evalSize('m') > evalSize());
  }
});

test('speed bump drawing routines, expressions and rotation work in both themes', () => {
  for (const theme of ['light', 'dark'] as const) {
    const valid = expectedImageIds(theme);
    for (const style of micro.speedBumpStyles) {
      assertDrawn(`speed bump ${style} (${theme})`, (ctx) => micro.drawSpeedBump(ctx, style, theme));
    }
    for (const style of [undefined, ...micro.speedBumpStyles]) {
      assert.ok(valid.has(evalIcon(theme, 'micro_speed_bumps', 'Point', { micro: 'speed_bump', style })));
    }
    const bumpLayer = micro.microDetailSymbolLayers(theme).find((item) => item.id === 'micro_speed_bumps');
    assert.ok(bumpLayer && bumpLayer.type === 'symbol');
    const rotParsed = createPropertyExpression(bumpLayer.layout?.['icon-rotate'], 'micro_speed_bumps.icon-rotate', latest.layout_symbol['icon-rotate'] as never);
    assert.equal(rotParsed.result, 'success');
    const evalRot = (bearing?: number) => Number((rotParsed.value as { evaluate: (...args: unknown[]) => unknown })
      .evaluate({ zoom: 19 }, { type: 1, properties: { micro: 'speed_bump', ...(bearing !== undefined ? { bearing } : {}) } }));
    assert.equal(evalRot(), 0);
    assert.equal(evalRot(90), 90);
    assert.equal(evalRot(42), 42);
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

    for (const id of [
      'micro_bike_parking_area', 'micro_bike_parking_area_edge', 'micro_bike_parking_line',
      'micro_planters_area', 'micro_planters_area_edge', 'micro_planters_line_edge', 'micro_planters_line',
      'micro_fountains_area', 'micro_fountains_area_edge',
      'micro_speed_bumps_area', 'micro_speed_bumps_area_edge', 'micro_speed_bumps_line',
    ]) {
      assert.ok(index(id) > index('street_sidewalk'), `${id} above street_sidewalk`);
      assert.ok(index(id) < index('buildings'), `${id} below buildings`);
    }

    const firstSymbol = style.layers.findIndex(({ type }) => type === 'symbol');
    for (const id of ['micro_manholes', 'micro_planters', 'micro_fountains', 'micro_bike_parking', 'micro_speed_bumps']) {
      const at = index(id);
      const layer = style.layers[at];
      assert.ok(at >= firstSymbol && at < index('roads_labels_minor'), `${id} below minor street labels`);
      assert.ok(at < index('pois') && at < index('restrooms') && at < index('traffic_signals'), `${id} below pins and signs`);
      assert.ok(!layer.layout?.['icon-ignore-placement'], `${id} does not ignore placement`);
      assert.equal(layer.type === 'symbol' && layer.layout?.['icon-allow-overlap'], false, `${id} avoids overlapping itself`);
    }
    for (const id of micro.bikeParkingLayerIds) {
      assert.equal(style.layers[index(id)].layout?.visibility, 'none', `${id} hidden until biking mode`);
    }
    for (const id of ['micro_manholes', 'micro_planters', 'micro_fountains', 'micro_speed_bumps']) {
      assert.notEqual(style.layers[index(id)].layout?.visibility, 'none', `${id} visible by default`);
    }

    const native = mapStyle(theme, { lazyDetails: false });
    assert.ok(!(micro.microDetailsSource in native.sources));
    assert.ok(!native.layers.some((layer) => layer.id.startsWith('micro_')));
  }
});
