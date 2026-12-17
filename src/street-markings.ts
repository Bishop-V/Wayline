// Lane lines, lane arrows and crosswalks for the closest zooms, built from OpenStreetMap lane and crossing tags by
// scripts/prepare-street-markings.mjs, in small grid cells and as one regional file.
import type { ExpressionSpecification, GeoJSONSourceSpecification, LayerSpecification } from 'maplibre-gl';
import type { Theme } from './map-palette';
import { asset } from './region';
import { roadWidth, widthAt } from './map-detail';
import { cellLoader } from './map-cells';

export const streetMarkingsSource = 'street-markings';
export const streetMarkingsFile = 'street-markings.geojson';

// MapLibre zoom levels. Google shows lane lines, turn arrows and crosswalks one step later on its scale, from about its
// zoom 18 when a junction fills the screen, so they come in here over the half step before 17.5 and 18.
export const streetMarkingZoom = { crossing: 17, lanes: 17.5, arrows: 18 };
/** The web map fetches markings once the view nears the first zoom that shows them. */
export const streetMarkingsFetchZoom = streetMarkingZoom.crossing - 0.5;
/** The most lanes a road can have and still get a line between each, as scripts/prepare-street-markings.mjs keeps. */
export const maxMarkedLanes = 8;

export function streetMarkingColors(theme: Theme) {
  // A shade off each road's own fill, so the markings read without competing with names and routes.
  return theme === 'dark'
    ? { lane: '#5f6977', localLane: '#4a525e', highwayLane: '#7488a6', arrow: '#69737f', highwayArrow: '#7c8fac' }
    : { lane: '#dde2e8', localLane: '#e6ebf1', highwayLane: '#c4d0e0', arrow: '#cfd5dd', highwayArrow: '#c4d0e0' };
}

/** Markings around a view. Each one is in every grid cell it touches, so the loader needs no margin. */
export const streetMarkingsAround = cellLoader<{ marking: string; lanes?: number; road?: string }>({
  directory: 'street-markings', regionalFile: streetMarkingsFile, maxCells: 16, firstPointCells: false,
});

/** `data` is a URL for the native apps; the web map starts empty and loads the cells as the view nears street level. */
export function streetMarkingsSourceSpec(data: GeoJSONSourceSpecification['data'] = asset(streetMarkingsFile)): GeoJSONSourceSpecification {
  return { type: 'geojson', data, buffer: 16, tolerance: 0.2 };
}

const marking = (value: string): ExpressionSpecification => ['==', ['get', 'marking'], value];
const fade = (zoom: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], zoom, 0, zoom + 0.5, 1];
const byRoad = (highway: string | number, local: string | number, major: string | number) =>
  ['match', ['get', 'road'], 'highway', highway, 'local', local, major] as ExpressionSpecification;
// The road widths that the lines are spread across, at the zooms where the road width curves have their stops.
const laneStops = [17, 18, 20];

/**
 * One layer for each line between lanes: the kth line sits k lane widths in from the road's left edge, as a share of
 * the road's drawn width, so it follows the road at every zoom.
 */
function laneLines(theme: Theme): LayerSpecification[] {
  const colors = streetMarkingColors(theme);
  return Array.from({ length: maxMarkedLanes - 1 }, (_, i): LayerSpecification => {
    const line = i + 1;
    const share: ExpressionSpecification = ['+', -1, ['/', 2 * line, ['get', 'lanes']]];
    return {
      id: 'street_lanes_' + line, type: 'line', source: streetMarkingsSource, minzoom: streetMarkingZoom.lanes,
      filter: ['all', marking('lanes'), ['>', ['get', 'lanes'], line]],
      layout: { 'line-join': 'round' },
      paint: {
        'line-color': byRoad(colors.highwayLane, colors.localLane, colors.lane),
        'line-width': ['interpolate', ['exponential', 2], ['zoom'], streetMarkingZoom.lanes, 0.6, 18, 0.8, 20, 2],
        'line-offset': ['interpolate', ['exponential', 1.6], ['zoom'], ...laneStops.flatMap((zoom) => [zoom, ['*', share,
          byRoad(widthAt(roadWidth.highway, zoom) / 2, widthAt(roadWidth.local, zoom) / 2, widthAt(roadWidth.major, zoom) / 2)]])],
        'line-opacity': fade(streetMarkingZoom.lanes),
      },
    } as LayerSpecification;
  });
}

/**
 * Markings draw on the road surface, above every road at ground level and below bridges and names: lane lines, then
 * turn arrows, then crosswalks mapped only as a point on the road. `crossing` is the paint of the footpaths that the
 * crosswalks continue.
 */
export function streetMarkingLayers(theme: Theme, crossing: { color: string; width: ExpressionSpecification }): LayerSpecification[] {
  const colors = streetMarkingColors(theme);
  return [
    ...laneLines(theme),
    {
      id: 'street_arrows', type: 'fill', source: streetMarkingsSource, minzoom: streetMarkingZoom.arrows, filter: marking('arrow'),
      paint: {
        'fill-color': ['match', ['get', 'road'], 'highway', colors.highwayArrow, colors.arrow],
        'fill-opacity': fade(streetMarkingZoom.arrows),
      },
    },
    {
      id: 'street_crossings', type: 'line', source: streetMarkingsSource, minzoom: streetMarkingZoom.crossing, filter: marking('crossing'),
      layout: { 'line-cap': 'butt' },
      paint: { 'line-color': crossing.color, 'line-width': crossing.width, 'line-opacity': fade(streetMarkingZoom.crossing) },
    },
  ];
}
