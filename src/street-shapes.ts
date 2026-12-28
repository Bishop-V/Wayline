import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { curbCrossings } from './curb-crossings';
import type { RawCrossing } from './curb-crossings';
import { curbSidewalks } from './curb-sidewalks';
import type { BuildingPoly, CurbSidewalk, ExplicitKerb } from './curb-sidewalks';
import type { Position, Street } from './ground-geometry';
import { dedupeAndStitch } from './line-stitch';
import { closeColorZooms, roadWidth, sidewalkWidth, widthAt } from './map-detail';
import { normalizeStreetWidths, streetCornersAndJunctions } from './street-corners';
import { crossingDepth, streetMarkingsSource } from './street-markings';

/**
 * The street shapes the web map works out from what is on screen, since the basemap has only centre lines: rounded
 * corners (including subtle alley returns and butt-cap joint fills), curb-aligned deduplicated sidewalks with exact
 * perpendicular slab joints and lowered kerbs at road intersections, seamlessly extended footpaths, curb-to-curb
 * clipped crosswalks, and arrow-clearing points for junctions and crosswalks.
 */
export const streetCornersSource = 'street-corners';
/** Sidewalks at the curb, slab joints, lowered kerbs, and stitched/extended footpaths. */
export const curbSidewalksSource = 'curb-sidewalks';
/** Crosswalks clipped strictly between the drawn curbs and deduplicated across tiles and sources. */
export const curbCrossingsSource = 'curb-crossings';
/** Junction points and crosswalk centres so one-way arrows stay clear even without server marking cells. */
export const streetClearSource = 'street-clear';
/** They show from the zoom where streets take their real widths and turn one flat colour. */
export const streetShapesZoom = 17;

const metresPerDegree = 111_195;
const circumference = 40_075_016.686;
/** Maximum padding (in metres) around the viewport when querying basemap features, capping work at z16.4–17. */
const maxMarginMetres = 220;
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

type BoundsBox = { west: number; south: number; east: number; north: number };

/** Keeps lines that come within a bounded margin around the view, so panning and zooming stay smooth and bounded. */
function viewWindow(map: MapLibreMap, eastScale: number): { box: BoundsBox; inside: (line: number[][]) => boolean } {
  const bounds = map.getBounds();
  const [west, south, east, north] = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  const padX = Math.min((east - west) * 0.55, maxMarginMetres / eastScale);
  const padY = Math.min((north - south) * 0.55, maxMarginMetres / metresPerDegree);
  const box: BoundsBox = { west: west - padX, south: south - padY, east: east + padX, north: north + padY };
  const inside = (line: number[][]) => {
    let minLon = Infinity, maxLon = -Infinity, minLat = Infinity, maxLat = -Infinity;
    for (const [lon, lat] of line) {
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
    }
    return maxLon >= box.west && minLon <= box.east && maxLat >= box.south && minLat <= box.north;
  };
  return { box, inside };
}

/** The streets, sidewalks, footpaths, crossings and junctions loaded near the view, in metres. */
function waysNearView(map: MapLibreMap) {
  const shrink = Math.cos(map.getCenter().lat * Math.PI / 180);
  const east = metresPerDegree * shrink;
  // Ground-true from zoom 17, so the pixel widths at 18 stand for these metres at every zoom the shapes show.
  const metresPerPixel = circumference * shrink / (512 * 2 ** 18);
  const { box, inside } = viewWindow(map, east);
  const metres = (geometry: GeoJSON.Geometry) => linesOf(geometry).filter(inside)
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
  const explicitKerbs: ExplicitKerb[] = [];
  const buildings: BuildingPoly[] = [];

  for (const { geometry, properties } of map.querySourceFeatures('basemap', { sourceLayer: 'buildings' })) {
    const props = properties as { kind?: string; layer?: number };
    if (props?.kind !== 'building') continue;
    if (props.layer !== undefined && Number(props.layer) < 0) continue;
    const rings: number[][][] = geometry.type === 'Polygon' ? [geometry.coordinates[0]]
      : geometry.type === 'MultiPolygon' ? geometry.coordinates.map((poly) => poly[0]) : [];
    for (const rawRing of rings) {
      if (!rawRing || rawRing.length < 3 || !inside(rawRing)) continue;
      const ring: Position[] = [];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [lon, lat] of rawRing) {
        const x = lon * east;
        const y = lat * metresPerDegree;
        ring.push([x, y]);
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      buildings.push({ minX, minY, maxX, maxY, ring });
    }
  }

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
      if (lon >= box.west && lon <= box.east && lat >= box.south && lat <= box.north) {
        extraJunctions.push([lon * east, lat * metresPerDegree]);
      }
    } else if (kind === 'kerb' && geometry.type === 'Point') {
      const kerb = properties.kerb;
      if (kerb !== 'lowered' && kerb !== 'flush') continue;
      const [lon, lat] = geometry.coordinates;
      if (lon >= box.west && lon <= box.east && lat >= box.south && lat <= box.north) {
        explicitKerbs.push({
          point: [lon * east, lat * metresPerDegree],
          kerb,
          ...(properties.tactile === true ? { tactile: true } : {}),
        });
      }
    }
  }

  const back = (line: Position[]) => line.map(([x, y]) => [x / east, y / metresPerDegree]);
  const backPoint = ([x, y]: Position): [number, number] => [x / east, y / metresPerDegree];
  return {
    box,
    streets,
    sidewalks,
    rawSidewalks,
    footpaths: rawFootpaths,
    steps: rawSteps,
    rawCrossings,
    extraJunctions,
    explicitKerbs,
    buildings,
    back,
    backPoint,
    sidewalkWidth: widthAt(sidewalkWidth, 18) * metresPerPixel,
    zebraPitch: 0.26 * widthAt(crossingDepth, 18) * metresPerPixel,
  };
}

/** Start warming street shapes just below zoom 17 so shapes are ready before z17 without scanning huge z15 areas. */
const prewarmZoom = streetShapesZoom - 0.6;

/** Keeps the shapes in step with the streets on screen without blocking active zoom gestures. */
export function followStreetShapes(map: MapLibreMap) {
  let style: unknown;
  let sourceRevision = 0;
  let covered: (BoundsBox & { revision: number }) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const setFeatures = (id: string, features: GeoJSON.Feature[]) => {
    const source = map.getSource(id) as GeoJSONSource | undefined;
    if (source) source.setData({ type: 'FeatureCollection', features });
  };

  const viewCovered = (requireFreshTiles: boolean) => {
    if (!covered) return false;
    if (requireFreshTiles && covered.revision !== sourceRevision) return false;
    const b = map.getBounds();
    return b.getWest() >= covered.west && b.getEast() <= covered.east
      && b.getSouth() >= covered.south && b.getNorth() <= covered.north;
  };

  const update = (force = false) => {
    if (timer) { clearTimeout(timer); timer = undefined; }
    // A new style starts with empty sources.
    if (map.style !== style) { style = map.style; covered = undefined; }
    if (!map.getSource(streetCornersSource) || map.getZoom() < prewarmZoom) return;
    // Skip redundant recomputation when the cached area already covers the current viewport at the current tile revision.
    if (!force && viewCovered(true)) return;
    const revisionAtStart = sourceRevision;
    const {
      box,
      streets,
      sidewalks,
      rawSidewalks,
      footpaths,
      steps,
      rawCrossings,
      extraJunctions,
      explicitKerbs,
      buildings,
      back,
      backPoint,
      sidewalkWidth: width,
      zebraPitch,
    } = waysNearView(map);
    // Avoid blanking already-drawn shapes during a transient mid-zoom tile reload.
    if (!streets.length) return;
    const line = (coordinates: Position[], properties: Record<string, string>): GeoJSON.Feature =>
      ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: back(coordinates) } });
    const polygon = (ring: Position[], properties: Record<string, string> = {}): GeoJSON.Feature =>
      ({ type: 'Feature', properties, geometry: { type: 'Polygon', coordinates: [back(ring)] } });

    const { streets: normalizedStreets, widthPatches } = normalizeStreetWidths(streets);
    const { corners, junctions, jointCaps } = streetCornersAndJunctions(normalizedStreets);
    setFeatures(streetCornersSource, [
      ...corners.filter((c) => !c.service).map(({ ring }) => polygon(ring)),
      ...jointCaps.map((ring) => polygon(ring)),
      ...widthPatches.map((ring) => polygon(ring)),
    ]);

    const curb = curbSidewalks(normalizedStreets, corners, width);
    const curbLines = curb.lines(sidewalks);
    const extendedFootpaths = curb.extendFootpaths(footpaths, rawSidewalks);
    const extendedSteps = curb.extendFootpaths(steps, rawSidewalks);
    const crossings = curbCrossings(normalizedStreets, corners, rawCrossings, { zebraPitch });
    const kerbs = curb.loweredKerbs(curbLines, explicitKerbs, buildings);
    const joints = curb.slabJoints(curbLines, kerbs);

    const kerbFeatures: GeoJSON.Feature[] = [];
    for (const kerb of kerbs) {
      kerbFeatures.push(polygon(kerb.apron, { path: 'kerb-apron' }));
      for (const slope of kerb.slopes) kerbFeatures.push(polygon(slope, { path: 'kerb-slope' }));
      if (kerb.tactile) kerbFeatures.push(polygon(kerb.tactile, { path: 'kerb-tactile' }));
      for (const wing of kerb.wings) kerbFeatures.push(line(wing, { path: 'kerb-wing' }));
    }

    setFeatures(curbSidewalksSource, [
      ...curbLines.map(({ line: sw, surface }) => line(sw, { path: 'sidewalk', ...(surface ? { surface } : {}) })),
      ...extendedFootpaths.map((fp) => line(fp, { path: 'footpath' })),
      ...extendedSteps.map((st) => line(st, { path: 'footpath', steps: 'yes' })),
      ...joints.map((joint) => line(joint, { path: 'sidewalk-joint' })),
      ...kerbFeatures,
    ]);

    setFeatures(curbCrossingsSource, crossings.map((c) => line(c.line, { marking: 'crossing', style: c.style })));

    const allJunctions = [...junctions, ...extraJunctions];
    setFeatures(streetClearSource, [
      ...allJunctions.map((pt): GeoJSON.Feature => ({
        type: 'Feature',
        properties: { marking: 'junction' },
        geometry: { type: 'Point', coordinates: backPoint(pt) },
      })),
      ...crossings.map((c) => line(c.line, { marking: 'crossing' })),
    ]);

    covered = { ...box, revision: revisionAtStart };
  };

  const schedule = (delay: number) => {
    if (timer || map.getZoom() < prewarmZoom) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!map.isZooming()) update();
    }, delay);
  };

  map.on('idle', () => update());
  map.on('moveend', () => update());
  map.on('move', () => {
    if (map.getZoom() < prewarmZoom) return;
    // Never interrupt an active zoom gesture once shapes are already covering the viewport.
    if (map.isZooming()) {
      if (!covered) schedule(120);
      return;
    }
    // During panning, only schedule if the viewport moved past our buffered coverage area.
    if (!viewCovered(false)) schedule(180);
  });
  map.on('sourcedata', (event) => {
    if ((event.sourceId === 'basemap' || event.sourceId === streetMarkingsSource) && event.isSourceLoaded) {
      sourceRevision++;
      if (!map.isZooming() && !map.isMoving()) schedule(120);
    }
  });
}
