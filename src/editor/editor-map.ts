// The editor's map: Wayline's basemap, faded, with the OpenStreetMap data being edited drawn on top in clear colours.
// It finds what is under the pointer and reports clicks and drags; editor.ts decides what they do.
import { Map as MapLibre, addProtocol, setWorkerUrl } from 'maplibre-gl';
import type { GeoJSONSource, MapGeoJSONFeature, MapMouseEvent } from 'maplibre-gl';
import type { Feature, FeatureCollection, Geometry } from 'geojson';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { Protocol } from 'pmtiles';
import { mapStyle } from '../map-style';
import type { Theme } from '../map-style';
import type { AreaKeys, Graph, LonLat, OsmWay } from './osm-graph';
import { hasDescriptiveTags, isArea, isClosed } from './osm-graph';

export type HitKind = 'point' | 'vertex' | 'line' | 'area' | 'midpoint';
/** What is under the pointer. A midpoint is the middle of one side of the selected line, where a new corner can go. */
export type Hit = { id: string; kind: HitKind; way?: string; index?: number };
export type DrawingState = { way?: string; nodes: string[]; area: boolean; cursor?: LonLat };
export type RenderState = { selected?: string; hovered?: string; drawing?: DrawingState; areaKeys: AreaKeys };

export type EditorMapEvents = {
  click(loc: LonLat, hit: Hit | undefined, event: MouseEvent): void;
  doubleClick(loc: LonLat, hit: Hit | undefined): void;
  /** Return true to drag what was pressed instead of panning the map. */
  dragStart(hit: Hit, loc: LonLat): boolean;
  drag(loc: LonLat, hit: Hit | undefined): void;
  dragEnd(loc: LonLat): void;
  pointerMove(loc: LonLat, hit: Hit | undefined): void;
  moveEnd(): void;
};

const empty: FeatureCollection = { type: 'FeatureCollection', features: [] };
const sources = ['editor-areas', 'editor-lines', 'editor-points', 'editor-vertices', 'editor-midpoints', 'editor-draft'] as const;
const majorRoads = /^(motorway|trunk|primary|secondary|tertiary)(_link)?$/;
const minorRoads = new Set(['residential', 'unclassified', 'living_street', 'service', 'road', 'busway']);
const paths = new Set(['footway', 'path', 'cycleway', 'steps', 'pedestrian', 'bridleway', 'track', 'corridor']);
const greenAreas = new Set(['grass', 'park', 'garden', 'pitch', 'playground', 'wood', 'forest', 'scrub', 'grassland', 'meadow',
  'recreation_ground', 'golf_course', 'village_green', 'allotments', 'cemetery', 'nature_reserve', 'orchard', 'farmland', 'heath']);
const waterAreas = new Set(['water', 'riverbank', 'reservoir', 'basin', 'wetland', 'swimming_pool', 'bay']);

/** The colour group a line is drawn in. */
export function lineClass(tags: Record<string, string>) {
  const { highway } = tags;
  if (highway && majorRoads.test(highway)) return 'major';
  if (highway && minorRoads.has(highway)) return 'minor';
  if (highway && paths.has(highway)) return 'path';
  if (tags.railway) return 'rail';
  if (tags.waterway) return 'water';
  if (tags.barrier) return 'barrier';
  if (tags.power) return 'power';
  if (highway) return 'minor';
  return hasDescriptiveTags(tags) ? 'other' : 'untagged';
}

/** The colour group an area is filled with. */
export function areaClass(tags: Record<string, string>) {
  if (tags.building || tags['building:part']) return 'building';
  if (tags.amenity === 'parking' || tags.parking) return 'parking';
  if (waterAreas.has(tags.natural) || waterAreas.has(tags.waterway) || waterAreas.has(tags.landuse) || waterAreas.has(tags.leisure) || tags.water) return 'water';
  if (greenAreas.has(tags.landuse) || greenAreas.has(tags.leisure) || greenAreas.has(tags.natural)) return 'green';
  if (tags.landuse) return 'landuse';
  return hasDescriptiveTags(tags) ? 'other' : 'untagged';
}

const feature = (geometry: Geometry, properties: Record<string, unknown>): Feature => ({ type: 'Feature', geometry, properties });

/**
 * The data as map shapes. As in iD, a line's corners only show while it is selected, hovered or being drawn, so the map
 * stays calm. Junctions and tagged corners (crossings, traffic signals) only show when zoomed in close, from their own layer.
 */
export function editorFeatures(graph: Graph, state: RenderState) {
  const areas: Feature[] = [];
  const lines: Feature[] = [];
  const points: Feature[] = [];
  const vertices: Feature[] = [];
  const midpoints: Feature[] = [];
  const active = new Set<string>();
  const activeWay = (id?: string) => {
    const way = id ? graph.way(id) : undefined;
    if (way) for (const node of way.nodes) active.add(node);
    return way;
  };
  const selectedWay = activeWay(state.selected);
  activeWay(state.hovered);
  // A hovered or selected corner keeps the corners of its lines in view, so they don't vanish under the pointer.
  for (const id of [state.selected, state.hovered]) if (id && graph.node(id)) for (const way of graph.parentWays(id)) activeWay(way.id);
  for (const node of state.drawing?.nodes ?? []) active.add(node);
  const uses = new Map<string, number>();
  for (const entity of graph.entities()) {
    if (entity.type !== 'way') continue;
    for (const node of new Set(entity.nodes)) uses.set(node, (uses.get(node) ?? 0) + 1);
    const coordinates = graph.wayPoints(entity);
    if (coordinates.length < 2) continue;
    const base = { id: entity.id, selected: entity.id === state.selected, hovered: entity.id === state.hovered };
    if (isArea(entity, state.areaKeys) && coordinates.length >= 4) {
      areas.push(feature({ type: 'Polygon', coordinates: [coordinates] }, { ...base, kind: 'area', cls: areaClass(entity.tags) }));
    } else {
      const closedUntagged = isClosed(entity) && !hasDescriptiveTags(entity.tags);
      lines.push(feature({ type: 'LineString', coordinates }, { ...base, kind: closedUntagged ? 'area' : 'line', cls: lineClass(entity.tags) }));
    }
  }
  for (const entity of graph.entities()) {
    if (entity.type !== 'node') continue;
    const count = uses.get(entity.id) ?? 0;
    const tagged = hasDescriptiveTags(entity.tags);
    const props = { id: entity.id, selected: entity.id === state.selected, hovered: entity.id === state.hovered, tagged };
    if (!count) {
      if (tagged || state.drawing?.nodes.includes(entity.id)) points.push(feature({ type: 'Point', coordinates: entity.loc }, { ...props, kind: 'point' }));
    } else if (tagged || count > 1 || active.has(entity.id) || entity.id === state.selected) {
      const isActive = active.has(entity.id) || entity.id === state.selected || entity.id === state.hovered;
      vertices.push(feature({ type: 'Point', coordinates: entity.loc }, { ...props, kind: 'vertex', shared: count > 1, active: isActive }));
    }
  }
  if (selectedWay && !state.drawing) midpoints.push(...wayMidpoints(graph, selectedWay));
  return { areas, lines, points, vertices, midpoints };
}

function wayMidpoints(graph: Graph, way: OsmWay) {
  const out: Feature[] = [];
  for (let index = 0; index < way.nodes.length - 1; index++) {
    const a = graph.node(way.nodes[index])?.loc;
    const b = graph.node(way.nodes[index + 1])?.loc;
    if (!a || !b) continue;
    out.push(feature({ type: 'Point', coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] },
      { id: way.id + ':' + index, way: way.id, index: index + 1, kind: 'midpoint', a, b }));
  }
  return out;
}

const colors = {
  light: {
    wash: '#ffffff', major: '#f0a63a', majorCase: '#a15c12', minor: '#ffffff', minorCase: '#7b828a', path: '#d2553c',
    rail: '#5d6166', water: '#3f8fd9', barrier: '#8c6a4a', power: '#8a5fbf', other: '#6f7780', untagged: '#d93a3a',
    building: '#c7a98c', green: '#5bb062', parking: '#8b97a3', landuse: '#9aa3ab', areaOther: '#a084cf',
    point: '#007687', vertex: '#ffffff', vertexEdge: '#3c4146', select: '#00b3c7', hover: '#8fdbe4',
  },
  dark: {
    wash: '#111111', major: '#e49a32', majorCase: '#5a3305', minor: '#d6d9dc', minorCase: '#1b1d1f', path: '#ff7a5c',
    rail: '#a3a8ae', water: '#5aa6ee', barrier: '#c19a72', power: '#b48ce6', other: '#9aa1a8', untagged: '#ff6b6b',
    building: '#a68a70', green: '#62b56a', parking: '#7d8994', landuse: '#7d858c', areaOther: '#a991d8',
    point: '#77d0dc', vertex: '#1d1d1d', vertexEdge: '#e6e6e6', select: '#3fd6e8', hover: '#2a7f89',
  },
};

function match(property: string, values: Record<string, string>, fallback: string) {
  return ['match', ['get', property], ...Object.entries(values).flat(), fallback] as unknown as string;
}

function addLayers(map: MapLibre, theme: Theme) {
  const c = colors[theme];
  for (const id of sources) map.addSource(id, { type: 'geojson', data: empty, promoteId: 'id' });
  // A light wash over the basemap, so the data being edited stands out the way a map in edit mode should.
  map.addSource('editor-wash', { type: 'geojson', data: feature({ type: 'Polygon', coordinates: [[[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]] }, {}) });
  map.addLayer({ id: 'editor-wash', type: 'fill', source: 'editor-wash', paint: { 'fill-color': c.wash, 'fill-opacity': 0.45 } });
  const areaColor = match('cls', { building: c.building, green: c.green, water: c.water, parking: c.parking, landuse: c.landuse, untagged: c.untagged }, c.areaOther);
  map.addLayer({ id: 'editor-area-fill', type: 'fill', source: 'editor-areas', paint: {
    'fill-color': areaColor,
    'fill-opacity': ['case', ['boolean', ['get', 'selected'], false], 0.42, ['match', ['get', 'cls'], 'landuse', 0.08, 'building', 0.38, 0.24]],
  } });
  map.addLayer({ id: 'editor-area-select', type: 'line', source: 'editor-areas',
    filter: ['any', ['get', 'selected'], ['get', 'hovered']],
    paint: { 'line-color': ['case', ['get', 'selected'], c.select, c.hover], 'line-width': 7, 'line-opacity': 0.75 } });
  map.addLayer({ id: 'editor-area-edge', type: 'line', source: 'editor-areas', paint: { 'line-color': areaColor, 'line-width': 2 } });
  map.addLayer({ id: 'editor-line-select', type: 'line', source: 'editor-lines', filter: ['any', ['get', 'selected'], ['get', 'hovered']],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['case', ['get', 'selected'], c.select, c.hover], 'line-width': 14, 'line-opacity': 0.75 } });
  map.addLayer({ id: 'editor-line-casing', type: 'line', source: 'editor-lines', filter: ['in', ['get', 'cls'], ['literal', ['major', 'minor']]],
    layout: { 'line-join': 'round', 'line-cap': 'round' },
    paint: { 'line-color': ['match', ['get', 'cls'], 'major', c.majorCase, c.minorCase], 'line-width': ['match', ['get', 'cls'], 'major', 9, 7] } });
  map.addLayer({ id: 'editor-line', type: 'line', source: 'editor-lines', layout: { 'line-join': 'round', 'line-cap': 'round' }, paint: {
    'line-color': match('cls', { major: c.major, minor: c.minor, path: c.path, rail: c.rail, water: c.water, barrier: c.barrier, power: c.power, untagged: c.untagged }, c.other),
    'line-width': ['match', ['get', 'cls'], 'major', 6, 'minor', 4.5, 'path', 2.5, 'rail', 2.5, 'water', 3, 2],
  } });
  // Paths and railways are dashed, as on most maps.
  map.addLayer({ id: 'editor-line-dash', type: 'line', source: 'editor-lines', filter: ['in', ['get', 'cls'], ['literal', ['path', 'rail', 'untagged']]],
    paint: { 'line-color': c.wash, 'line-width': 1.5, 'line-dasharray': [2, 2] } });
  map.addLayer({ id: 'editor-draft', type: 'line', source: 'editor-draft',
    paint: { 'line-color': c.select, 'line-width': 3, 'line-dasharray': [1.5, 1.2] } });
  map.addLayer({ id: 'editor-midpoints', type: 'circle', source: 'editor-midpoints', minzoom: 16, paint: {
    'circle-radius': 4.5, 'circle-color': c.vertex, 'circle-opacity': 0.9, 'circle-stroke-color': c.select, 'circle-stroke-width': 1.5,
  } });
  // Junctions and tagged corners of lines that aren't selected: small, and only when zoomed in close.
  map.addLayer({ id: 'editor-vertices-quiet', type: 'circle', source: 'editor-vertices', minzoom: 18.5, filter: ['!', ['get', 'active']], paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 18.5, 2.5, 20, 3.5],
    'circle-color': ['case', ['get', 'tagged'], c.point, c.vertex],
    'circle-stroke-color': c.vertexEdge,
    'circle-stroke-width': 1,
  } });
  map.addLayer({ id: 'editor-vertices', type: 'circle', source: 'editor-vertices', filter: ['get', 'active'], paint: {
    'circle-radius': ['case', ['get', 'selected'], 7, ['get', 'tagged'], 5.5, 4.5],
    'circle-color': ['case', ['get', 'selected'], c.select, ['get', 'tagged'], c.point, c.vertex],
    'circle-stroke-color': ['case', ['get', 'hovered'], c.select, c.vertexEdge],
    'circle-stroke-width': 1.5,
  } });
  map.addLayer({ id: 'editor-points-halo', type: 'circle', source: 'editor-points', filter: ['any', ['get', 'selected'], ['get', 'hovered']],
    paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 9, 19, 13], 'circle-color': ['case', ['get', 'selected'], c.select, c.hover], 'circle-opacity': 0.55 } });
  // Points grow as the map zooms in, so a street of shops isn't a wall of dots when zoomed out.
  map.addLayer({ id: 'editor-points', type: 'circle', source: 'editor-points', paint: {
    'circle-radius': ['interpolate', ['linear'], ['zoom'], 16, 3.5, 18, 5, 20, 7],
    'circle-color': ['case', ['get', 'tagged'], c.point, c.untagged],
    'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 16, 1, 19, 2],
  } });
}

const hitLayers: [string, HitKind][] = [
  ['editor-midpoints', 'midpoint'], ['editor-vertices', 'vertex'], ['editor-points', 'point'], ['editor-vertices-quiet', 'vertex'],
  ['editor-line', 'line'], ['editor-line-casing', 'line'], ['editor-area-edge', 'area'], ['editor-area-fill', 'area'],
];

function boundsSize(featureItem: MapGeoJSONFeature) {
  const geometry = featureItem.geometry;
  if (geometry.type !== 'Polygon') return 0;
  const ring = geometry.coordinates[0];
  const xs = ring.map(([x]) => x);
  const ys = ring.map(([, y]) => y);
  return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
}

export type EditorMap = ReturnType<typeof createEditorMap>;

export function createEditorMap(container: HTMLElement, theme: Theme, view: { center: LonLat; zoom: number }, events: EditorMapEvents) {
  // The main map registers the tile protocol and worker when it draws with WebGL; the editor needs them either way.
  if (document.getElementById('map')?.dataset.renderer !== 'webgl') {
    setWorkerUrl(workerUrl);
    addProtocol('pmtiles', new Protocol().tile);
  }
  const map = new MapLibre({
    container, style: mapStyle(theme, { webPins: false }), center: view.center, zoom: view.zoom, maxZoom: 21,
    attributionControl: false, dragRotate: false, pitchWithRotate: false, validateStyle: false, fadeDuration: 0,
    pixelRatio: Math.min(window.devicePixelRatio || 1, 2), doubleClickZoom: true,
  });
  let ready = false;
  let pending: { graph: Graph; state: RenderState } | undefined;
  let dragging: Hit | undefined;
  let pressedAt: [number, number] = [0, 0];
  let moved = false;
  let lastHover: string | undefined;
  map.touchZoomRotate.disableRotation();

  const at = (x: number, y: number): LonLat => {
    const { lng, lat } = map.unproject([x, y]);
    return [lng, lat];
  };

  function hitAt(x: number, y: number, radius = 9): Hit | undefined {
    if (!ready) return;
    const box: [[number, number], [number, number]] = [[x - radius, y - radius], [x + radius, y + radius]];
    const layers = hitLayers.map(([id]) => id).filter((id) => map.getLayer(id));
    const found = map.queryRenderedFeatures(box, { layers });
    for (const [layer, kind] of hitLayers) {
      let matches = found.filter((item) => item.layer.id === layer);
      if (!matches.length) continue;
      // Inside overlapping areas, the smallest one is the one people mean (the building, not the neighbourhood).
      if (layer === 'editor-area-fill') {
        matches = map.queryRenderedFeatures([x, y], { layers: [layer] });
        if (!matches.length) continue;
        matches.sort((a, b) => boundsSize(a) - boundsSize(b));
      }
      const props = matches[0].properties as Record<string, unknown>;
      if (kind === 'midpoint') return { id: String(props.id), kind, way: String(props.way), index: Number(props.index) };
      return { id: String(props.id), kind: props.kind === 'area' ? 'area' : kind };
    }
  }

  map.on('load', () => {
    addLayers(map, theme);
    ready = true;
    if (pending) render(pending.graph, pending.state);
  });
  map.on('click', (event: MapMouseEvent) => {
    events.click([event.lngLat.lng, event.lngLat.lat], hitAt(event.point.x, event.point.y), event.originalEvent);
  });
  map.on('dblclick', (event: MapMouseEvent) => {
    events.doubleClick([event.lngLat.lng, event.lngLat.lat], hitAt(event.point.x, event.point.y));
  });
  map.on('moveend', () => events.moveEnd());

  const canvas = map.getCanvasContainer();
  const pointer = (event: PointerEvent) => {
    const rect = canvas.getBoundingClientRect();
    return [event.clientX - rect.left, event.clientY - rect.top] as const;
  };
  canvas.addEventListener('pointerdown', (event) => {
    if (event.button !== 0 || !ready) return;
    const [x, y] = pointer(event);
    const hit = hitAt(x, y, event.pointerType === 'touch' ? 16 : 9);
    if (!hit || !events.dragStart(hit, at(x, y))) return;
    dragging = hit;
    pressedAt = [x, y];
    moved = false;
    map.dragPan.disable();
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
  });
  canvas.addEventListener('pointermove', (event) => {
    const [x, y] = pointer(event);
    if (dragging) {
      // A press that wobbles a pixel or two is still a click, not a move.
      if (!moved && Math.hypot(x - pressedAt[0], y - pressedAt[1]) < 4) return;
      moved = true;
      events.drag(at(x, y), hitAt(x, y));
      return;
    }
    if (event.pointerType === 'touch' || !ready) return;
    const hit = hitAt(x, y);
    const key = hit ? hit.kind + hit.id : undefined;
    canvas.classList.toggle('editor-map-over', Boolean(hit));
    if (key !== lastHover || pending?.state.drawing) events.pointerMove(at(x, y), hit);
    lastHover = key;
  });
  const endDrag = (event: PointerEvent) => {
    if (!dragging) return;
    const [x, y] = pointer(event);
    const hit = dragging;
    dragging = undefined;
    map.dragPan.enable();
    events.dragEnd(at(x, y));
    // The press stopped the map's own click, so a press that didn't move is passed on as one,
    // such as clicking a corner of the selected line to select that corner.
    if (!moved && event.type === 'pointerup') events.click(at(x, y), hit, event);
  };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  function render(graph: Graph, state: RenderState) {
    pending = { graph, state };
    if (!ready) return;
    const shapes = editorFeatures(graph, state);
    const set = (id: typeof sources[number], features: Feature[]) =>
      (map.getSource(id) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features });
    set('editor-areas', shapes.areas);
    set('editor-lines', shapes.lines);
    set('editor-points', shapes.points);
    set('editor-vertices', shapes.vertices);
    set('editor-midpoints', shapes.midpoints);
    set('editor-draft', draftFeatures(graph, state.drawing));
  }

  return {
    map,
    render,
    hitAt,
    /** Turns off double-click zoom while drawing, where a double click finishes the line. */
    setDrawing(drawing: boolean) {
      if (drawing) map.doubleClickZoom.disable();
      else map.doubleClickZoom.enable();
      canvas.classList.toggle('editor-map-drawing', drawing);
    },
    view() {
      const { lng, lat } = map.getCenter();
      const bounds = map.getBounds();
      return { center: [lng, lat] as LonLat, zoom: map.getZoom(), bounds: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()] as [number, number, number, number] };
    },
    /** The distance in screen pixels between two map points at the current zoom. */
    pixels(a: LonLat, b: LonLat) {
      const p = map.project(a);
      const q = map.project(b);
      return Math.hypot(p.x - q.x, p.y - q.y);
    },
    flyTo(center: LonLat, zoom?: number) {
      map.easeTo({ center, zoom: zoom ?? map.getZoom(), duration: 500 });
    },
    resize() { map.resize(); },
    remove() { map.remove(); },
  };
}

function draftFeatures(graph: Graph, drawing?: DrawingState): Feature[] {
  if (!drawing?.cursor || !drawing.nodes.length) return [];
  const last = graph.node(drawing.nodes[drawing.nodes.length - 1])?.loc;
  if (!last) return [];
  const coordinates: LonLat[] = [last, drawing.cursor];
  const first = graph.node(drawing.nodes[0])?.loc;
  if (drawing.area && first && drawing.nodes.length > 1) coordinates.push(first);
  return [feature({ type: 'LineString', coordinates }, {})];
}
