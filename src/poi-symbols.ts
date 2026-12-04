import {
  Banknote, Beef, BedDouble, Beer, Bike, BookOpen, Building2, BusFront, Camera, CarFront, Circle, Coffee, Croissant,
  Droplets, Flower2, Footprints, Fuel, Gem, Gift, Glasses, GraduationCap, Hammer, IceCreamCone, Landmark, MoonStar, PawPrint,
  Pill, Plane, Plus, Scissors, Shirt, ShoppingBag, ShoppingCart, Smartphone, Sofa, Sparkles,
  TramFront, Trees, Utensils, WashingMachine, Wine, Wrench, createElement,
} from 'lucide';
import type { IconNode } from 'lucide';
import type { Place } from './places';

type SymbolStyle = { glyph: IconNode; color: string; zoom: number; landmarkZoom?: number };
const styles = new Map<string, SymbolStyle>();
const parkingSign: IconNode = [['path', { d: 'M8 20V4h5a4.5 4.5 0 0 1 0 9H8' }]];
const hospitalSign: IconNode = [['path', { d: 'M6 4v16M18 4v16M6 12h12' }]];

function category(glyph: IconNode, color: string, zoom: number, kinds: string[], landmarkZoom?: number) {
  const style = { glyph, color, zoom, landmarkZoom };
  for (const kind of kinds) styles.set(kind, style);
}

category(BedDouble, '#76509a', 14, ['hotel', 'motel', 'hostel', 'guest_house', 'resort']);
category(Utensils, '#ad501e', 14.5, ['restaurant']);
category(Utensils, '#ad501e', 15, ['fast_food', 'food_court']);
category(Beer, '#ad501e', 14.75, ['bar', 'pub', 'biergarten']);
category(Coffee, '#ad501e', 14.5, ['cafe', 'coffee_shop', 'tea']);
category(Croissant, '#ad501e', 14.5, ['bakery']);
category(IceCreamCone, '#ad501e', 14.5, ['ice_cream']);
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
category(ShoppingBag, '#285f87', 14, ['department_store']);
category(ShoppingCart, '#285f87', 14, ['supermarket']);
category(ShoppingCart, '#285f87', 15, ['convenience']);
category(ShoppingBag, '#285f87', 15, ['cannabis', 'variety_store', 'sports']);
category(Shirt, '#285f87', 15, ['clothes']);
category(BookOpen, '#285f87', 15, ['books']);
category(Sofa, '#285f87', 15, ['furniture', 'interior_decoration']);
category(Beef, '#285f87', 15, ['butcher']);
category(Wine, '#285f87', 15, ['alcohol']);
category(Glasses, '#285f87', 17.5, ['optician']);
category(Flower2, '#285f87', 17.5, ['florist', 'garden_centre']);
category(Scissors, '#285f87', 17.5, ['hairdresser', 'tailor']);
category(Footprints, '#285f87', 17.5, ['shoes', 'shoe_repair']);
category(Sparkles, '#285f87', 17.5, ['beauty', 'cosmetics']);
category(Gem, '#285f87', 17.5, ['jewelry']);
category(Gift, '#285f87', 17.5, ['gift']);
category(PawPrint, '#285f87', 17.5, ['pet', 'pet_grooming']);
category(Smartphone, '#285f87', 17.5, ['mobile_phone', 'electronics']);
category(Hammer, '#285f87', 17.5, ['hardware', 'doityourself']);
category(WashingMachine, '#285f87', 17.5, ['laundry', 'dry_cleaning']);
category(Fuel, '#63636b', 17.5, ['fuel']);
category(CarFront, '#63636b', 17.5, ['car', 'car_rental']);
category(Wrench, '#63636b', 17.5, ['car_repair', 'car_parts', 'tyres']);
category(Droplets, '#63636b', 17.5, ['car_wash']);
category(hospitalSign, '#b63549', 12.5, ['hospital'], 11.5);
category(Plus, '#a04270', 14.5, ['clinic']);
category(Plus, '#a04270', 15, ['doctors', 'dentist']);
category(Pill, '#a04270', 15, ['pharmacy', 'chemist']);
category(BookOpen, '#3d687d', 14, ['library', 'community_centre']);
category(PawPrint, '#70569b', 12, ['zoo'], 10.75);
category(Camera, '#70569b', 12, ['aquarium', 'theme_park'], 10.75);
category(Camera, '#70569b', 13.5, ['attraction'], 11.75);
category(Camera, '#70569b', 14.5, ['viewpoint', 'artwork']);
category(Landmark, '#70569b', 13.25, ['museum', 'stadium'], 12);
category(Landmark, '#70569b', 14, ['gallery', 'theatre', 'cinema', 'arts_centre', 'memorial', 'monument', 'place_of_worship']);
category(GraduationCap, '#446c76', 12.75, ['university'], 11.25);
category(GraduationCap, '#446c76', 13.5, ['college']);
category(GraduationCap, '#5052a0', 14.5, ['school', 'kindergarten']);
category(Bike, '#327452', 15, ['sports_centre', 'fitness_centre', 'bicycle_rental']);
category(Building2, '#63636b', 16, ['building', 'office', 'post_office']);
category(Banknote, '#63636b', 16, ['bank']);
category(parkingSign, '#50678c', 17.5, ['parking']);

const generic: SymbolStyle = { glyph: Circle, color: '#53646c', zoom: 17.5 };
const campusBuilding: SymbolStyle = { glyph: GraduationCap, color: '#5a7381', zoom: 15.75 };
const worshipIcons = new Map<string, IconNode>([
  ['christian', [['path', { d: 'M12 3v18M6 9h12' }]]],
  ['muslim', MoonStar],
  ['jewish', [['polygon', { points: '12 3 20 17 4 17' }], ['polygon', { points: '4 7 20 7 12 21' }]]],
  ['buddhist', [['circle', { cx: '12', cy: '12', r: '9' }], ['path', { d: 'M12 3v18M3 12h18M5.6 5.6l12.8 12.8m0-12.8L5.6 18.4' }]]],
]);
const worshipCharacters = new Map([['hindu', 'ॐ'], ['sikh', '☬'], ['taoist', '☯'], ['shinto', '⛩']]);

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

export function poiPriority(place: Place, minZoom: number) {
  if (minZoom < 14) return 0;
  if (place.campus) return 1;
  if (minZoom < 15) return 2;
  return 3;
}

const transitKinds = new Set(['station', 'railway_station', 'tram_stop', 'light_rail', 'bus_station',
  'bus_stop', 'platform', 'stop', 'stop_position']);

export function poiLabelKey(place: Place) {
  const kind = transitKinds.has(place.kind) ? 'transit' : place.kind;
  return `${kind}:${place.name.toLowerCase()}`;
}

export function poiIcon({ kind, campus, religion }: Pick<Place, 'kind' | 'campus' | 'religion'>) {
  const faith = kind === 'place_of_worship' ? religion ?? '' : '';
  const character = worshipCharacters.get(faith);
  const glyph = worshipIcons.get(faith) ?? poiStyle(kind, campus).glyph;
  const icon = createElement(character ? [] : glyph, { class: 'lucide', 'aria-hidden': 'true' });
  if (character) {
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', '12');
    text.setAttribute('y', '12');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('font-size', '21');
    text.setAttribute('fill', 'currentColor');
    text.setAttribute('stroke', 'none');
    text.textContent = character;
    icon.append(text);
  }
  return icon;
}
