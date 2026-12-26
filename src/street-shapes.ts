import type { GeoJSONSource, GeoJSONSourceSpecification, LayerSpecification, Map as MapLibreMap } from 'maplibre-gl';
import { curbSidewalks } from './curb-sidewalks';
import { length, segmentGrid, segmentsOf, nearest, sub, touch } from './ground-geometry';
import type { Position, Street } from './ground-geometry';
import { roadWidth, sidewalkWidth, widthAt } from './map-detail';
import { streetCorners } from './street-corners';
import { streetMarkingsSource } from './street-markings';

/**
 * The street shapes the web map works out from what is on screen, since the basemap has only centre lines: rounded
 * corners, and sidewalks set against the curb.
 */
export const streetCornersSource = 'street-corners';
/** Sidewalks at the curb, with the `surface` the street markings give some, and the links from footpaths to them. */
export const curbSidewalksSource = 'curb-sidewalks';
/** They show from the zoom where streets take their real widths and turn one flat colour. */
export const streetShapesZoom = 17;

const metresPerDegree = 111_195;
const circumference = 40_075_016.686;
type Basemap = { kind?: string; kind_detail?: string; is_link?: unknown; is_bridge?: unknown; is_tunnel?: unknown };
const widthClass: Record<string, keyof typeof roadWidth> = { highway: 'highway', major_road: 'major', minor_road: 'local' };

/** The kind of width a basemap road draws with, for the ones that take rounded corners. */
function streetClass({ kind = '', kind_detail: detail, is_link: link }: Basemap) {
  const found = widthClass[kind];
  if (!found || detail === 'service') return;
  if (link) return 'local';
  return detail === 'trunk' ? 'highway' : found;
}

/** The width in CSS pixels at zoom 18 of a street on the ground. */
function pixelsAt18(properties: Basemap) {
  const found = properties.is_bridge || properties.is_tunnel ? undefined : streetClass(properties);
  return found && widthAt(roadWidth[found], 18);
}

const isSidewalk = ({ kind, kind_detail: detail, is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && detail === 'sidewalk' && !bridge && !tunnel;
const isFootpath = ({ kind, kind_detail: detail = '', is_bridge: bridge, is_tunnel: tunnel }: Basemap) =>
  kind === 'path' && ['footway', 'pedestrian', 'steps'].includes(detail) && !bridge && !tunnel;

/** The corners' layer and the shapes' empty sources for a style. Only the web map can work the shapes out. */
export function streetShapeStyle(web: boolean, color: string) {
  const layers: LayerSpecification[] = web
    ? [{ id: 'street_corners', type: 'fill', source: streetCornersSource, minzoom: streetShapesZoom, paint: { 'fill-color': color } }] : [];
  const empty = (): GeoJSONSourceSpecification => ({ type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  const sources: Record<string, GeoJSONSourceSpecification> = web
    ? { [streetCornersSource]: empty(), [curbSidewalksSource]: empty() } : {};
  return { layers, sources };
}

function linesOf(geometry: GeoJSON.Geometry): number[][][] {
  if (geometry.type === 'LineString') return [geometry.coordinates];
  return geometry.type === 'MultiLineString' ? geometry.coordinates : [];
}

/** Keeps lines that come within half a screen of the view, so a short pan finds its shapes already drawn. */
function nearView(map: MapLibreMap) {
  const bounds = map.getBounds();
  const [west, south, east, north] = [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  const x = (east - west) / 2, y = (north - south) / 2;
  const outside = (values: number[], low: number, high: number) => Math.max(...values) < low || Math.min(...values) > high;
  return (line: number[][]) => !outside(line.map(([lon]) => lon), west - x, east + x)
    && !outside(line.map(([, lat]) => lat), south - y, north + y);
}

/** Where a footpath stops, and its next point back. */
type PathEnd = { end: Position; inside: Position };
type Sidewalk = { line: Position[]; surface?: string };

/** The streets, sidewalks and footpath ends loaded near the view, in metres, and the way back from metres to the map. */
function waysNearView(map: MapLibreMap) {
  const shrink = Math.cos(map.getCenter().lat * Math.PI / 180);
  const east = metresPerDegree * shrink;
  // Ground-true from zoom 17, so the pixel widths at 18 stand for these metres at every zoom the shapes show.
  const metresPerPixel = circumference * shrink / (512 * 2 ** 18);
  const inView = nearView(map);
  const metres = (geometry: GeoJSON.Geometry) => linesOf(geometry).filter(inView)
    .map((line) => line.map(([lon, lat]): Position => [lon * east, lat * metresPerDegree]));
  const streets: Street[] = [], sidewalks: Sidewalk[] = [], ends: PathEnd[] = [];
  for (const { geometry, properties } of map.querySourceFeatures('basemap', { sourceLayer: 'roads' })) {
    const basemap = properties as Basemap;
    const pixels = pixelsAt18(basemap);
    if (pixels !== undefined) streets.push(...metres(geometry).map((line) => ({ line, width: pixels * metresPerPixel })));
    else if (isSidewalk(basemap)) sidewalks.push(...metres(geometry).map((line) => ({ line })));
    else if (isFootpath(basemap)) ends.push(...metres(geometry).flatMap((line): PathEnd[] => [
      { end: line[0], inside: line[1] }, { end: line[line.length - 1], inside: line[line.length - 2] }]));
  }
  const surfaced = map.querySourceFeatures(streetMarkingsSource, { filter: ['all', ['==', ['get', 'marking'], 'path'], ['==', ['get', 'path'], 'sidewalk']] });
  for (const { geometry, properties } of surfaced) {
    sidewalks.push(...metres(geometry).map((line) => ({ line, surface: String(properties.surface) })));
  }
  const back = (line: Position[]) => line.map(([x, y]) => [x / east, y / metresPerDegree]);
  return { streets, sidewalks, ends, back, sidewalkWidth: widthAt(sidewalkWidth, 18) * metresPerPixel };
}

/** The footpath ends that lie on a mapped sidewalk, once each. */
function endsOnSidewalks(ends: PathEnd[], sidewalks: Sidewalk[]) {
  const near = segmentGrid(segmentsOf(sidewalks.map(({ line }) => ({ line, width: 0 }))));
  return ends.filter(({ end }, i) => near(end).some((segment) => nearest(end, segment).distance <= touch)
    && !ends.slice(0, i).some((other) => length(sub(other.end, end)) < touch));
}

/** Keeps the shapes in step with the streets on screen. */
export function followStreetShapes(map: MapLibreMap) {
  let shown: Record<string, string> = {};
  let style: unknown;
  const show = (id: string, features: GeoJSON.Feature[]) => {
    const source = map.getSource(id) as GeoJSONSource | undefined;
    const next = JSON.stringify(features);
    if (!source || next === shown[id]) return;
    shown[id] = next;
    source.setData({ type: 'FeatureCollection', features });
  };
  const update = () => {
    // A new style starts with empty sources.
    if (map.style !== style) { style = map.style; shown = {}; }
    if (!map.getSource(streetCornersSource) || map.getZoom() < streetShapesZoom) return;
    const { streets, sidewalks, ends, back, sidewalkWidth: width } = waysNearView(map);
    const line = (coordinates: Position[], properties: Record<string, string>): GeoJSON.Feature =>
      ({ type: 'Feature', properties, geometry: { type: 'LineString', coordinates: back(coordinates) } });
    const corners = streetCorners(streets);
    show(streetCornersSource, corners.map(({ ring }) =>
      ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [back(ring)] } })));
    const curb = curbSidewalks(streets, corners, width);
    show(curbSidewalksSource, [
      ...sidewalks.map(({ line: mapped, surface }) => line(curb.line(mapped), { path: 'sidewalk', ...(surface ? { surface } : {}) })),
      ...endsOnSidewalks(ends, sidewalks).flatMap(({ end, inside }) => {
        const link = curb.link(inside, end);
        return link ? [line(link, { path: 'footpath' })] : [];
      }),
    ]);
  };
  // Tiles are in by the time the map is idle; a pan over loaded ones needn't wait for that.
  map.on('idle', update);
  map.on('moveend', update);
}
