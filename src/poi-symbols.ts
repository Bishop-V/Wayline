import {
  BedDouble, Beer, Bike, BookOpen, Building2, BusFront, Camera, Coffee, Cross, GraduationCap, Landmark,
  MapPin, Plane, ShoppingBag, SquareParking, TramFront, Trees, Utensils, createElement,
} from 'lucide';
import type { IconNode } from 'lucide';
import type { Place } from './places';

type SymbolStyle = { glyph: IconNode; color: string; zoom: number; landmarkZoom?: number };
const styles = new Map<string, SymbolStyle>();

function category(glyph: IconNode, color: string, zoom: number, kinds: string[], landmarkZoom?: number) {
  const style = { glyph, color, zoom, landmarkZoom };
  for (const kind of kinds) styles.set(kind, style);
}

category(BedDouble, '#76509a', 14, ['hotel', 'motel', 'hostel', 'guest_house', 'resort']);
category(Utensils, '#ad501e', 15, ['restaurant', 'fast_food', 'food_court']);
category(Beer, '#ad501e', 15, ['bar', 'pub', 'biergarten']);
category(Coffee, '#ad501e', 15, ['cafe', 'coffee_shop', 'bakery', 'ice_cream', 'tea']);
category(Trees, '#327452', 13.25, ['park'], 11.5);
category(Trees, '#327452', 12.5, ['nature_reserve', 'national_park'], 10.75);
category(Trees, '#327452', 14, ['golf_course', 'camp_site', 'garden']);
category(Trees, '#327452', 15, ['playground']);
category(TramFront, '#265c95', 12.75, ['station', 'railway_station', 'ferry_terminal'], 12.25);
category(TramFront, '#265c95', 13.5, ['tram_stop', 'light_rail']);
category(BusFront, '#265c95', 16, ['bus_station', 'bus_stop', 'platform', 'stop', 'stop_position']);
category(Plane, '#355f80', 12.75, ['aerodrome', 'airport'], 10.5);
category(Plane, '#355f80', 14, ['terminal']);
category(ShoppingBag, '#285f87', 13.25, ['mall'], 12);
category(ShoppingBag, '#285f87', 14, ['marketplace']);
category(ShoppingBag, '#285f87', 14.5, ['supermarket', 'department_store']);
category(ShoppingBag, '#285f87', 15, ['convenience', 'clothes', 'books', 'furniture', 'interior_decoration',
  'cannabis', 'chemist', 'butcher', 'variety_store', 'alcohol', 'sports']);
category(Cross, '#a93d49', 12.5, ['hospital'], 11.5);
category(Cross, '#a93d49', 14, ['clinic', 'pharmacy', 'doctors', 'dentist']);
category(BookOpen, '#3d687d', 14, ['library', 'community_centre']);
category(Camera, '#70569b', 12, ['zoo', 'aquarium', 'theme_park'], 10.75);
category(Camera, '#70569b', 13.5, ['attraction'], 11.75);
category(Camera, '#70569b', 14.5, ['viewpoint', 'artwork']);
category(Landmark, '#70569b', 13.25, ['museum', 'stadium'], 12);
category(Landmark, '#70569b', 14, ['gallery', 'theatre', 'cinema', 'arts_centre', 'memorial', 'monument', 'place_of_worship']);
category(GraduationCap, '#446c76', 12.75, ['university'], 11.25);
category(GraduationCap, '#446c76', 13.5, ['college']);
category(GraduationCap, '#5052a0', 14.5, ['school', 'kindergarten']);
category(Bike, '#327452', 15, ['sports_centre', 'fitness_centre', 'bicycle_rental']);
category(Building2, '#63636b', 16, ['building', 'office', 'bank', 'post_office']);
category(SquareParking, '#50678c', 17.5, ['parking']);

const generic: SymbolStyle = { glyph: MapPin, color: '#53646c', zoom: 17.5 };
const campusBuilding: SymbolStyle = { glyph: GraduationCap, color: '#5a7381', zoom: 15.75 };

export function poiStyle(kind: string, campus?: true) {
  if (campus && kind === 'building') return campusBuilding;
  return styles.get(kind) ?? generic;
}

export function poiMinZoom(place: Place) {
  const style = poiStyle(place.kind, place.campus);
  if (place.campus && place.kind === 'parking') return 16.25;
  if (place.areaM2) {
    if (place.areaM2 >= 800_000) return place.kind === 'park' ? 11 : 10.75;
    if (place.areaM2 >= 140_000) return 11.75;
    if (place.areaM2 >= 45_000) return Math.min(style.zoom, 12.75);
    return style.zoom;
  }
  // Use an existing Wikidata link as a prominence signal for eligible landmark categories.
  return place.wikidata ? style.landmarkZoom ?? style.zoom : style.zoom;
}

export function poiIcon(kind: string, campus?: true) {
  return createElement(poiStyle(kind, campus).glyph, { class: 'lucide', 'aria-hidden': 'true' });
}
