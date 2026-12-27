import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { curbCrossings } from './curb-crossings';
import type { RawCrossing } from './curb-crossings';
import { curbSidewalks } from './curb-sidewalks';
import type { CurbSidewalk } from './curb-sidewalks';
import type { Position, Street } from './ground-geometry';
import { dedupeAndStitch } from './line-stitch';
import { closeColorZooms, roadWidth, sidewalkWidth, widthAt } from './map-detail';
import { streetCorners, streetJunctions } from './street-corners';
import { crossingDepth, streetMarkingsSource } from './street-markings';

/**
 * The street shapes the web map works out from what is on screen, since the basemap has only centre lines: rounded
 * corners (including subtle alley returns), curb-aligned deduplicated sidewalks, seamlessly extended footpaths,
 * curb-to-curb clipped crosswalks, and arrow-clearing points for junctions and crosswalks.
 */
export const streetCornersSource = 'street-corners';
/** Sidewalks at the curb, with the `surface` the street markings give some, and stitched/extended footpaths. */
export const curbSidewalksSource = 'curb-sidewalks';
/** Crosswalks clipped strictly between the drawn curbs and deduplicated across tiles and sources. */
export const curbCrossingsSource = 'curb-crossings';
/** Junction points and crosswalk centres so one-way arrows stay clear even without server marking cells. */
export const streetClearSource = 'street-clear';
/** They show from the zoom where streets take their real widths and turn one flat colour. */
export const streetShapesZoom = 17;

const metresPerDegree = 111_195;
const circumference = 40_075_016.686;
type Basemap = { kind?: string; kind_detail?: string; is_link?: unknown; is_bridge?: unknown; is_tunnel?: unknown };
const widthClass: Record<string, keyof typeof roadWidth> = { highway: 'highway', major_road: 'major', minor_road: 'local' };

/** The kind of width a basemap road draws with, for the ones that take rounded corners. */
function streetClass({ kind = '', kind_detail: detail, is_link: link }: Basemap) {
  if (kind === 'other' || detail === 'service') return 'service';
  const found = widthClass[kind];
  if (!found) return;
  if (link) return 'local';
  return detail === 'trunk' ? 'highway' : found;
}

/** The width in CSS pixels at zoom 18 of a street on the ground, and whether it is a service alley/driveway. */
function streetSpecAt18(properties: Basemap): { pixels: number; service: boolean } | undefined {
  if (properties.is_bridge || properties.is_tunnel) return;
  const found = streetClass(properties);
  if (!found) return;
  return { pixels: widthAt(roadWidth[found], 18), service: found === 'service' };
}

const isSidewalk = ({ kind, kind_detail: detail, is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && detail === 'sidewalk' && !bridge && !tunnel;
const isFootpath = ({ kind, kind_detail: detail = '', is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && ['footway', 'pedestrian'].includes(detail) && !bridge && !tunnel;
const isSteps = ({ kind, kind_detail: detail, is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && detail === 'steps' && !bridge && !tunnel;
const isTrail = ({ kind, kind_detail: detail = '', is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && ['cycleway', 'path'].includes(detail) && !bridge && !tunnel;
const isCrossing = ({ kind, kind_detail: detail, is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && detail === 'crossing' && !bridge && !tunnel;

/** The corners' layer and the shapes' empty sources for a style. Only the web map can work the shapes out. */
export function streetShapeStyle(web: boolean, color: string) {
  const layers: LayerSpecification[] = web
    ? [{
      id: 'street_corners',
      type: 'fill',
      source: streetCornersSource,
      minzoom: closeColorZooms[1],
      paint: { 'fill-color': color },
    }] : [];
  const empty = (): GeoJSONSourceSpecification => ({
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
    buffer: 64,
    tolerance: 0.2,
  });
  const sources: Record<string, GeoJSONSourceSpecification> = web
    ? {
      [streetCornersSource]: empty(),
      [curbSidewalksSource]: empty(),
      [curbCrossingsSource]: empty(),
      [streetClearSource]: empty(),
    } : {};
  return { layers, sources };
}

function linesOf(geometry: GeoJSON.Geometry): number[][][] {
  if (geometry.type === 'LineString') return [geometry.coordinates];
  return geometry.type === 'MultiLineString' ? geometry.coordinates : [];
}

/** Keeps lines that come within one screen of the view, so panning finds its shapes already drawn. */
function nearView(map: MapLibreMap) {
  const bounds = map.getBounds();
  const [west, south, east, north] = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  const x = east - west, y = north - south;
  const outside = (values: number[], low: number, high: number) => Math.max(...values) < low || Math.min(...values) > high;
  return (line: number[][]) => !outside(line.map(([lon]) => lon), west - x, east + x)
    && !outside(line.map(([, lat]) => lat), south - y, north + y);
}

/** The streets, sidewalks, footpaths, crossings and junctions loaded near the view, in metres. */
function waysNearView(map: MapLibreMap) {
  const shrink = Math.cos(map.getCenter().lat * Math.PI / 180);
  const east = metresPerDegree * shrink;
  // Ground-true from zoom 17, so the pixel widths at 18 stand for these metres at every zoom the shapes show.
  const metresPerPixel = circumference * shrink / (512 * 2 ** 18);
  const inView = nearView(map);
  const metres = (geometry: GeoJSON.Geometry) => linesOf(geometry).filter(inView)
    .map((line) => line.map(([lon, lat]): Position => [lon * east, lat * metresPerDegree]));

  const streetGroups = new Map<string, { width: number; service: boolean; lines: Position[][] }>();
  const rawBasemapSidewalks: Position[][] = [];
  const rawBasemapFootpaths: Position[][] = [];
  const rawBasemapSteps: Position[][] = [];
  const rawBasemapTrails: Position[][] = [];
  const rawBasemapCrossings: Position[][] = [];

  for (const { geometry, properties } of map.querySourceFeatures('basemap', { sourceLayer: 'roads' })) {
    const basemap = properties as Basemap;
    const spec = streetSpecAt18(basemap);
    if (spec) {
      const width = spec.pixels * metresPerPixel;
      const key = `${spec.pixels}:${spec.service ? 1 : 0}`;
      const group = streetGroups.get(key) ?? { width, service: spec.service, lines: [] };
      group.lines.push(...metres(geometry));
      streetGroups.set(key, group);
    } else if (isSidewalk(basemap)) {
      rawBasemapSidewalks.push(...metres(geometry));
    } else if (isFootpath(basemap)) {
      rawBasemapFootpaths.push(...metres(geometry));
    } else if (isSteps(basemap)) {
      rawBasemapSteps.push(...metres(geometry));
    } else if (isTrail(basemap)) {
      rawBasemapTrails.push(...metres(geometry));
    } else if (isCrossing(basemap)) {
      rawBasemapCrossings.push(...metres(geometry));
    }
  }

  const streets: Street[] = [];
  for (const { width, service, lines } of streetGroups.values()) {
    for (const line of dedupeAndStitch(lines, 1.0)) {
      streets.push({ line, width, ...(service ? { service: true } : {}) });
    }
  }

  const rawSidewalks = dedupeAndStitch(rawBasemapSidewalks, 1.0);
  const rawFootpaths = dedupeAndStitch(rawBasemapFootpaths, 1.0);
  const rawSteps = dedupeAndStitch(rawBasemapSteps, 1.0);
  const rawTrails = dedupeAndStitch(rawBasemapTrails, 1.0);
  const sidewalks: CurbSidewalk[] = rawSidewalks.map((line) => ({ line }));
  const rawCrossings: RawCrossing[] = [
    ...dedupeAndStitch(rawBasemapCrossings, 1.5).map((line) => ({ line, style: 'zebra' })),
    ...[...rawSidewalks, ...rawFootpaths, ...rawSteps, ...rawTrails]
      .map((line) => ({ line, style: 'zebra', implicit: true })),
  ];
  const extraJunctions: Position[] = [];

  const markings = map.getSource(streetMarkingsSource) ? map.querySourceFeatures(streetMarkingsSource) : [];
  for (const { geometry, properties } of markings) {
    const kind = properties?.marking;
    if (kind === 'path' && properties?.path === 'sidewalk') {
      const surface = String(properties.surface);
      sidewalks.push(...metres(geometry).map((line) => ({ line, surface })));
    } else if (kind === 'sidewalk') {
      const surface = properties.surface ? String(properties.surface) : undefined;
      sidewalks.push(...metres(geometry).map((line) => ({ line, ...(surface ? { surface } : {}) })));
    } else if (kind === 'crossing') {
      const style = properties.style ? String(properties.style) : 'unknown';
      rawCrossings.push(...metres(geometry).map((line) => ({ line, style, fromMarkings: true })));
    } else if (kind === 'crossing_unmarked') {
      rawCrossings.push(...metres(geometry).map((line) => ({ line, style: 'none', unmarked: true, fromMarkings: true })));
    } else if (kind === 'junction' && geometry.type === 'Point') {
      const [lon, lat] = geometry.coordinates;
      extraJunctions.push([lon * east, lat * metresPerDegree]);
    }
  }

  const back = (line: Position[]) => line.map(([x, y]) => [x / east, y / metresPerDegree]);
  const backPoint = ([x, y]: Position): [number, number] => [x / east, y / metresPerDegree];
  return {
    streets,
    sidewalks,
    rawSidewalks,
    footpaths: rawFootpaths,
    steps: rawSteps,
    rawCrossings,
    extraJunctions,
    back,
    backPoint,
    sidewalkWidth: widthAt(sidewalkWidth, 18) * metresPerPixel,
    zebraPitch: 0.26 * widthAt(crossingDepth, 18) * metresPerPixel,
  };
}

/** Start computing street shapes below zoom 17 so curb sidewalks and crossings are warm before zooming past it. */
const prewarmZoom = streetShapesZoom - 1.5;

/** Keeps the shapes in step with the streets on screen. */
export function followStreetShapes(map: MapLibreMap) {
  let shown: Record<string, string> = {};
  let style: unknown;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const show = (id: string, features: GeoJSON.Feature[]) => {
    const source = map.getSource(id) as GeoJSONSource | undefined;
    const next = JSON.stringify(features);
    if (!source || next === shown[id]) return;
    shown[id] = next;
    source.setData({ type: 'FeatureCollection', features });
  };
  const update = () => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    // A new style starts with empty sources.
    if (map.style !== style) { style = map.style; shown = {}; }
    if (!map.getSource(streetCornersSource) || map.getZoom() < prewarmZoom) return;
    const {
      streets,
      sidewalks,
      rawSidewalks,
      footpaths,
      steps,
      rawCrossings,
      extraJunctions,
      back,
      backPoint,
      sidewalkWidth: width,
      zebraPitch,
    } = waysNearView(map);
    // Avoid blanking already-drawn shapes during a transient mid-zoom tile reload.
    if (!streets.length) return;
    const line = (coordinates: Position[], properties: Record<string, string>): GeoJSON.Feature =>
      ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: back(coordinates) } });

    const corners = streetCorners(streets);
    show(streetCornersSource, corners.map(({ ring }) =>
      ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [back(ring)] } })));

    const curb = curbSidewalks(streets, corners, width);
    const curbLines = curb.lines(sidewalks);
    const extendedFootpaths = footpaths.map((fp) => curb.extendFootpath(fp, rawSidewalks));
    const extendedSteps = steps.map((st) => curb.extendFootpath(st, rawSidewalks));
    show(curbSidewalksSource, [
      ...curbLines.map(({ line: sw, surface }) => line(sw, { path: 'sidewalk', ...(surface ? { surface } : {}) })),
      ...extendedFootpaths.map((fp) => line(fp, { path: 'footpath' })),
      ...extendedSteps.map((st) => line(st, { path: 'footpath', steps: 'yes' })),
    ]);

    const crossings = curbCrossings(streets, corners, rawCrossings, { zebraPitch });
    show(curbCrossingsSource, crossings.map((c) => line(c.line, { marking: 'crossing', style: c.style })));

    const junctions = [...streetJunctions(streets), ...extraJunctions];
    show(streetClearSource, [
      ...junctions.map((pt): GeoJSON.Feature => ({
        type: 'Feature',
        properties: { marking: 'junction' },
        geometry: { type: 'Point', coordinates: backPoint(pt) },
      })),
      ...crossings.map((c) => line(c.line, { marking: 'crossing' })),
    ]);
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(update, 150);
  };
  // Tiles are in by the time the map is idle; a pan over loaded ones needn't wait for that.
  map.on('idle', update);
  map.on('moveend', update);
  map.on('move', schedule);
  map.on('sourcedata', (event) => {
    if ((event.sourceId === 'basemap' || event.sourceId === streetMarkingsSource) && event.isSourceLoaded) update();
  });
}
