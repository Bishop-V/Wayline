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
  return potted;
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
  return [micro.speedDipImageId];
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
    // A planter mapped as an area is drawn as its outline alone.
    const planters = micro.microDetailSymbolLayers(theme).find((item) => item.id === 'micro_planters');
    assert.ok(planters && planters.type === 'symbol');
    assert.match(JSON.stringify(planters.filter), /"Point"/);
    assert.doesNotMatch(JSON.stringify(planters.filter), /Polygon/);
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
    assertDrawn(`dip (${theme})`, (ctx) => micro.drawSpeedDip(ctx, theme));
    assert.ok(valid.has(evalIcon(theme, 'micro_speed_bumps', 'Point', { micro: 'speed_bump', style: 'dip' })));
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

test('a bump mapped as a line is drawn only when it is short and carries on into no other', () => {
  const line = (micro_: 'speed_bump' | 'planter', from: number, to: number) => ({
    type: 'Feature' as const,
    properties: { micro: micro_ },
    geometry: { type: 'LineString' as const, coordinates: [[-114, 51 + from / 111_320], [-114, 51 + to / 111_320]] },
  });
  const across = line('speed_bump', 0, 8);
  const planter = line('planter', 100, 220);
  const street = line('speed_bump', 300, 420);
  const pieces = [line('speed_bump', 500, 510), line('speed_bump', 510, 523)];
  assert.deepEqual(micro.withoutCalmedStreets([across, planter, street, ...pieces]), [across, planter]);
  // One on a cell's edge comes from both cells.
  assert.deepEqual(micro.withoutCalmedStreets([across, across]), [across, across]);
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
      'micro_speed_bumps_area', 'micro_speed_bumps_line',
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

function maxTurnDegrees(ring: number[][], closed: boolean): number {
  const pts = closed ? ring.slice(0, -1) : ring;
  const k = pts.length;
  const cosLat = Math.cos((pts[0][1] * Math.PI) / 180);
  const sx = 111_320 * cosLat;
  const sy = 111_320;
  let max = 0;
  const start = closed ? 0 : 1;
  const end = closed ? k : k - 1;
  for (let i = start; i < end; i++) {
    const a = pts[(i - 1 + k) % k];
    const b = pts[i];
    const c = pts[(i + 1) % k];
    const ux = (b[0] - a[0]) * sx;
    const uy = (b[1] - a[1]) * sy;
    const vx = (c[0] - b[0]) * sx;
    const vy = (c[1] - b[1]) * sy;
    const lu = Math.hypot(ux, uy);
    const lv = Math.hypot(vx, vy);
    if (lu < 1e-6 || lv < 1e-6) continue;
    const deg = (Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (lu * lv)))) * 180) / Math.PI;
    if (deg > max) max = deg;
  }
  return max;
}

test('smoothCurvedRing leaves rectangles and sharp 90-degree polygons unchanged', () => {
  const rect = [
    [-114.085, 51.054],
    [-114.0849, 51.054],
    [-114.0849, 51.0541],
    [-114.085, 51.0541],
    [-114.085, 51.054],
  ];
  assert.equal(micro.smoothCurvedRing(rect), rect);

  const lShape = [
    [-114.085, 51.054],
    [-114.0849, 51.054],
    [-114.0849, 51.05405],
    [-114.08495, 51.05405],
    [-114.08495, 51.0541],
    [-114.085, 51.0541],
    [-114.085, 51.054],
  ];
  assert.equal(micro.smoothCurvedRing(lShape), lShape);
});

test('smoothCurvedRing smooths circular and straight-sided curved-corner planters', () => {
  const cx = -114.085;
  const cy = 51.054;
  const cosLat = Math.cos((cy * Math.PI) / 180);
  const r = 3;
  const circle: number[][] = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    circle.push([cx + (Math.cos(a) * r) / (111_320 * cosLat), cy + (Math.sin(a) * r) / 111_320]);
  }
  circle.push(circle[0]);
  const smoothCircle = micro.smoothCurvedRing(circle);
  assert.notEqual(smoothCircle, circle);
  assert.ok(smoothCircle.length > circle.length * 2);
  assert.ok(maxTurnDegrees(smoothCircle, true) < maxTurnDegrees(circle, true) * 0.5);
  for (const [lon, lat] of smoothCircle) {
    const dist = Math.hypot((lon - cx) * 111_320 * cosLat, (lat - cy) * 111_320);
    assert.ok(dist > r * 0.9 && dist < r * 1.02, `radius drifted to ${dist}`);
  }

  // Real 24-vertex planter with straight edges and jagged curved corners.
  const planter = [
    [-114.085716, 51.05459], [-114.085734, 51.05459], [-114.085739, 51.054591], [-114.085744, 51.054591],
    [-114.085747, 51.054589], [-114.085746, 51.054586], [-114.085745, 51.054582], [-114.085745, 51.054569],
    [-114.085748, 51.054564], [-114.085748, 51.054562], [-114.085745, 51.05456], [-114.085739, 51.054561],
    [-114.085735, 51.054562], [-114.085716, 51.054562], [-114.085711, 51.054561], [-114.085706, 51.05456],
    [-114.085703, 51.054562], [-114.085702, 51.054565], [-114.085705, 51.054569], [-114.085705, 51.054582],
    [-114.085702, 51.054585], [-114.085701, 51.054589], [-114.085704, 51.054591], [-114.08571, 51.054591],
    [-114.085716, 51.05459],
  ];
  const smoothPlanter = micro.smoothCurvedRing(planter);
  assert.notEqual(smoothPlanter, planter);
  assert.ok(maxTurnDegrees(smoothPlanter, true) < maxTurnDegrees(planter, true) * 0.5);
  assert.deepEqual(smoothPlanter[0], smoothPlanter[smoothPlanter.length - 1]);
  // Straight north edge middle stays at y = 51.05459 (clamped cut avoids bowing long edges).
  const northMid = smoothPlanter.filter(([lon, lat]) => lon > -114.085733 && lon < -114.085717 && lat > 51.05458);
  assert.ok(northMid.length >= 2);
  for (const [, lat] of northMid) {
    assert.ok(Math.abs(lat - 51.05459) < 1e-6, `straight north edge bowed to ${lat}`);
  }
});

test('smoothMicroFeature handles Polygon holes, MultiPolygon, LineString and Point', () => {
  const mkCircle = (cx: number, cy: number, r: number) => {
    const cosLat = Math.cos((cy * Math.PI) / 180);
    const pts: number[][] = [];
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      pts.push([cx + (Math.cos(a) * r) / (111_320 * cosLat), cy + (Math.sin(a) * r) / 111_320]);
    }
    pts.push(pts[0]);
    return pts;
  };
  const polyWithHole = micro.smoothMicroFeature({
    type: 'Feature',
    properties: { micro: 'planter' },
    geometry: { type: 'Polygon', coordinates: [mkCircle(-114.085, 51.054, 4), mkCircle(-114.085, 51.054, 2)] },
  });
  assert.equal(polyWithHole.geometry.type, 'Polygon');
  assert.ok(polyWithHole.geometry.coordinates[0].length > 20);
  assert.ok(polyWithHole.geometry.coordinates[1].length > 20);

  const multiPoly = micro.smoothMicroFeature({
    type: 'Feature',
    properties: { micro: 'planter' },
    geometry: { type: 'MultiPolygon', coordinates: [[mkCircle(-114.085, 51.054, 4)]] },
  });
  assert.equal(multiPoly.geometry.type, 'MultiPolygon');
  assert.ok(multiPoly.geometry.coordinates[0][0].length > 20);

  const curvedLine = [
    [-114.085, 51.054],
    [-114.08498, 51.05401],
    [-114.08496, 51.05403],
    [-114.08495, 51.05406],
  ];
  const smoothedLine = micro.smoothMicroFeature({
    type: 'Feature',
    properties: { micro: 'planter' },
    geometry: { type: 'LineString', coordinates: curvedLine },
  });
  assert.equal(smoothedLine.geometry.type, 'LineString');
  assert.ok(smoothedLine.geometry.coordinates.length > curvedLine.length);
  assert.deepEqual(smoothedLine.geometry.coordinates[0], curvedLine[0]);
  assert.deepEqual(smoothedLine.geometry.coordinates[smoothedLine.geometry.coordinates.length - 1], curvedLine[curvedLine.length - 1]);

  const shortLine = {
    type: 'Feature' as const,
    properties: { micro: 'planter' as const },
    geometry: { type: 'LineString' as const, coordinates: [[-114.085, 51.054], [-114.0849, 51.054]] },
  };
  assert.equal(micro.smoothMicroFeature(shortLine), shortLine);

  const pt = {
    type: 'Feature' as const,
    properties: { micro: 'planter' as const },
    geometry: { type: 'Point' as const, coordinates: [-114.085, 51.054] },
  };
  assert.equal(micro.smoothMicroFeature(pt), pt);
});

test('a planter mapped as a line is drawn as separate boxes, edge and fill breaking together', () => {
  const layers = micro.microDetailGroundLayers('light');
  const dashes = (id: string) => {
    const layer = layers.find((one) => one.id === id);
    assert.ok(layer?.type === 'line');
    return layer.paint?.['line-dasharray'] as number[];
  };
  const fill = dashes('micro_planters_line');
  const edge = dashes('micro_planters_line_edge');
  assert.equal(fill.length, 2);
  // The edge is about 1.7 times as wide, and dashes are counted in widths.
  fill.forEach((dash, at) => assert.ok(Math.abs(dash / edge[at]! - 1.7) < 0.05));
});
