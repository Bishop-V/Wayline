import {
  BedDouble, Beer, Bike, BookOpen, Building2, BusFront, Camera, Coffee, Cross, GraduationCap, Landmark,
  MapPin, Plane, ShoppingBag, TramFront, Trees, Utensils, createElement,
} from 'lucide';
import type { IconNode } from 'lucide';

type SymbolStyle = { glyph: IconNode; color: string; zoom: number };
const styles = new Map<string, SymbolStyle>();

function category(glyph: IconNode, color: string, zoom: number, kinds: string[]) {
  const style = { glyph, color, zoom };
  for (const kind of kinds) styles.set(kind, style);
}

category(BedDouble, '#76509a', 13.5, ['hotel', 'motel', 'hostel', 'guest_house', 'resort']);
category(Utensils, '#ad501e', 15, ['restaurant', 'fast_food', 'food_court']);
category(Beer, '#ad501e', 15, ['bar', 'pub', 'biergarten']);
category(Coffee, '#ad501e', 15, ['cafe', 'coffee_shop', 'bakery', 'ice_cream', 'tea']);
category(Trees, '#327452', 13.5, ['park', 'nature_reserve', 'garden', 'playground', 'camp_site', 'golf_course']);
category(TramFront, '#265c95', 13.5, ['station', 'tram_stop', 'railway_station', 'light_rail', 'ferry_terminal']);
category(BusFront, '#265c95', 16, ['bus_station', 'bus_stop', 'platform', 'stop', 'stop_position']);
category(Plane, '#355f80', 13.5, ['aerodrome', 'airport', 'terminal']);
category(ShoppingBag, '#285f87', 15, ['supermarket', 'mall', 'marketplace', 'department_store', 'convenience', 'clothes',
  'books', 'furniture', 'interior_decoration', 'cannabis', 'chemist', 'butcher', 'variety_store', 'alcohol']);
category(Cross, '#a93d49', 14, ['hospital', 'clinic', 'pharmacy', 'doctors', 'dentist']);
category(BookOpen, '#3d687d', 14, ['library', 'community_centre']);
category(Camera, '#70569b', 13.5, ['attraction', 'viewpoint', 'zoo', 'aquarium', 'artwork', 'theme_park']);
category(Landmark, '#70569b', 14, ['museum', 'gallery', 'theatre', 'cinema', 'arts_centre', 'memorial', 'monument', 'place_of_worship']);
category(GraduationCap, '#3e6877', 14.5, ['school', 'university', 'college', 'kindergarten']);
category(Bike, '#327452', 15, ['sports_centre', 'fitness_centre', 'bicycle_rental']);
category(Building2, '#53646c', 16, ['building', 'office', 'bank', 'post_office']);

const generic = { glyph: MapPin, color: '#53646c', zoom: 17.5 };

export function poiStyle(kind: string) {
  return styles.get(kind) ?? generic;
}

export function poiIcon(kind: string) {
  return createElement(poiStyle(kind).glyph, { class: 'lucide', 'aria-hidden': 'true' });
}
