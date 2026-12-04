import type { Feature, FeatureCollection, MultiPolygon, Point as GeoJSONPoint, Polygon } from 'geojson';
import { mapDetail } from './map-detail';
import type { MapView } from './map-renderer';
import type { Theme } from './map-style';
import type { Point } from './places';
import { asset } from './region';

type IndoorSpace = Omit<Feature<Polygon | MultiPolygon, {
  osm: string; kind: 'room' | 'area' | 'corridor'; levels: number[]; name?: string; label?: Point;
}>, 'bbox'> & { bbox: [number, number, number, number] };

export type IndoorPlan = {
  spaces: FeatureCollection<Polygon | MultiPolygon, IndoorSpace['properties']>;
  labels: FeatureCollection<GeoJSONPoint, { name: string }>;
  placeIds: ReadonlySet<string>;
};

export function indoorColors(theme: Theme) {
  return theme === 'dark'
    ? { room: '#455252', hall: '#2d3839', wall: '#738080', ink: '#f2f4f1', halo: '#283033' }
    : { room: '#e2e9ed', hall: '#f8faf8', wall: '#8c9aa5', ink: '#354851', halo: '#f7f9f8' };
}

export function setupIndoorMap(map: MapView) {
  const control = document.getElementById('indoor-floor')!;
  const select = control.querySelector('select')!;
  let spaces: IndoorSpace[] = [];
  let requested = false;
  let level: number | undefined;
  let floorList = '';
  let displayed = '';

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
      void fetch(asset('indoor.geojson')).then(async (response) => {
        if (!response.ok) return;
        const data = await response.json() as { features: IndoorSpace[] };
        if (!Array.isArray(data.features)) return;
        spaces = data.features;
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
        features: showNames ? features.flatMap(({ properties: { name, label } }) => name && label ? [{
          type: 'Feature', geometry: { type: 'Point', coordinates: label }, properties: { name },
        }] : []) : [],
      },
      placeIds: new Set(visible.filter(({ properties }) => showNames || !properties.levels.includes(level!))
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
