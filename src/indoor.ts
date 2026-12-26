import type { Feature, FeatureCollection, MultiPolygon, Point as GeoJSONPoint, Polygon } from 'geojson';
import { mapDetail } from './map-detail';
import type { MapView } from './map-renderer';
import type { Theme } from './map-style';
import { pinnedPlaceOsm } from './places';
import type { Point } from './places';
import { asset } from './region';
import { facilityBadge, facilityImage, facilityName } from './facility-icons';
import type { Facility } from './facility-icons';

type IndoorSpace = Omit<Feature<Polygon | MultiPolygon, {
  osm: string; kind: 'room' | 'area' | 'corridor'; levels: number[]; name?: string; label?: Point; use?: 'toilets' | 'stairs';
}>, 'bbox'> & { bbox: [number, number, number, number] };

export type IndoorPlan = {
  spaces: FeatureCollection<Polygon | MultiPolygon, IndoorSpace['properties']>;
  labels: FeatureCollection<GeoJSONPoint, { name: string }>;
  /** Stairs, lifts, restrooms and the like on this floor, each with the image of its badge. */
  facilities: FeatureCollection<GeoJSONPoint, { icon: string; name?: string }>;
  /** Places on other floors, whose pins are hidden while this floor shows. */
  placeIds: ReadonlySet<string>;
};

// Businesses are only ever pins on the map, never bare names on their unit. A room's name is drawn on the
// floor plan only when it is a unit number like "210" or "B12", which reads like a house number.
const unitNumber = /^(?=.*\d)[\p{L}\d .#/-]{1,8}$/u;

export function indoorRoomLabel(name: string | undefined, osm: string, pinned: (osm: string) => boolean) {
  return name && !pinned(osm) && unitNumber.test(name.trim()) ? name : undefined;
}

/**
 * The badges for one floor. A thing that already has a place pin keeps only the pin, so nothing is marked twice.
 */
export function indoorFacilities(all: Feature<GeoJSONPoint, Facility>[], level: number, pinned: (osm: string) => boolean): IndoorPlan['facilities'] {
  return {
    type: 'FeatureCollection',
    features: all.flatMap(({ geometry, properties }) => {
      const badge = facilityBadge(properties);
      if (!badge || !properties.levels.includes(level) || pinned(properties.osm)) return [];
      const name = facilityName(badge);
      return [{ type: 'Feature' as const, geometry, properties: { icon: facilityImage(badge), ...(name ? { name } : {}) } }];
    }),
  };
}

export function indoorColors(theme: Theme) {
  return theme === 'dark'
    ? { room: '#3b382f', hall: '#2a3038', wall: '#6d654f', shut: '#333a42', toilets: '#30354f', ink: '#f2f4f1', halo: '#283033' }
    : { room: '#fdf9ef', hall: '#ffffff', wall: '#d9ccab', shut: '#f1f3f4', toilets: '#e0e5ff', ink: '#354851', halo: '#ffffff' };
}

export function setupIndoorMap(map: MapView) {
  const control = document.getElementById('indoor-floor')!;
  const select = control.querySelector('select')!;
  let spaces: IndoorSpace[] = [];
  let facilities: Feature<GeoJSONPoint, Facility>[] = [];
  let requested = false;
  let level: number | undefined;
  let floorList = '';
  let displayed = '';
  let pinned: ((osm: string) => boolean) | undefined;

  function clear() {
    control.hidden = true;
    level = undefined;
    if (displayed) map.setIndoor();
    displayed = '';
  }

  function showFloor() {
    const { zoom, bounds: [[west, south], [east, north]] } = map.browseViewport();
    if (zoom < mapDetail.indoor) { clear(); return; }
    if (!requested) {
      requested = true;
      void Promise.all([fetch(asset('indoor.geojson')), pinnedPlaceOsm().catch(() => () => false)]).then(async ([response, isPinned]) => {
        if (!response.ok) return;
        const data = await response.json() as { features: IndoorSpace[]; facilities?: Feature<GeoJSONPoint, Facility>[] };
        if (!Array.isArray(data.features)) return;
        pinned = isPinned;
        spaces = data.features;
        // Files built before facilities have none.
        facilities = data.facilities ?? [];
        showFloor();
      }).catch(() => {});
    }
    const visible = spaces.filter(({ bbox: [left, bottom, right, top] }) =>
      left <= east && right >= west && bottom <= north && top >= south);
    if (!visible.length) { clear(); return; }

    const levels = [...new Set(visible.flatMap(({ properties }) => properties.levels))].sort((a, b) => b - a);
    if (level === undefined || !levels.includes(level)) {
      level = levels.reduce((closest, floor) => Math.abs(floor) < Math.abs(closest) ? floor : closest);
    }
    if (floorList !== levels.join(',')) {
      floorList = levels.join(',');
      select.replaceChildren(...levels.map((floor) => new Option(String(floor), String(floor))));
    }
    select.value = String(level);
    control.hidden = levels.length === 1;

    const showNames = zoom >= mapDetail.indoorNames;
    const key = level + ':' + showNames + ':' + visible.map(({ properties }) => properties.osm).join(',');
    if (key === displayed) return;
    displayed = key;
    const features = visible.filter(({ properties }) => properties.levels.includes(level!))
      .sort((a, b) => Number(a.properties.kind === 'room') - Number(b.properties.kind === 'room'));
    map.setIndoor({
      spaces: { type: 'FeatureCollection', features },
      labels: {
        type: 'FeatureCollection',
        features: showNames ? features.flatMap(({ properties: { name, label, osm } }) => {
          const text = indoorRoomLabel(name, osm, pinned ?? (() => false));
          return text && label ? [{ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: label }, properties: { name: text } }] : [];
        }) : [],
      },
      facilities: indoorFacilities(facilities, level, pinned ?? (() => false)),
      // Shops on this floor keep their pins; only places on the other floors step aside.
      placeIds: new Set(visible.filter(({ properties }) => !properties.levels.includes(level!))
        .map(({ properties }) => properties.osm)),
    });
  }

  select.addEventListener('change', () => {
    level = Number(select.value);
    showFloor();
  });
  map.onMoveEnd(showFloor);
  showFloor();
}
