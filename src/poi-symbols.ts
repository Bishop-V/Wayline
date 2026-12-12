import {
  Armchair, Baby, Banknote, Beef, BedDouble, Beer, Bike, BookOpen, Building2, BusFront, Camera, CarFront, Circle, Coffee,
  Croissant, Drama, Droplets, Film, Flower2, Footprints, Fuel, Gem, Gift, Glasses, GraduationCap, Hammer, IceCreamCone, Landmark, Library, Mail,
  MoonStar, Mountain, Palette, PawPrint, Pill, Plane, Plus, Sailboat, Scissors, Shirt, ShoppingBag, ShoppingCart, Smartphone, Sofa,
  Sparkles, Toilet, TramFront, Trees, Trophy, Umbrella, Utensils, WashingMachine, Wine, Wrench, createElement,
} from 'lucide';
import type { IconNode } from 'lucide';
import type { Place } from './places';

type SymbolStyle = { glyph: IconNode; color: string; zoom: number; landmarkZoom?: number };
const styles = new Map<string, SymbolStyle>();
const parkingSign: IconNode = [['path', { d: 'M8 20V4h5a4.5 4.5 0 0 1 0 9H8' }]];
const hospitalSign: IconNode = [['path', { d: 'M6 4v16M18 4v16M6 12h12' }]];

// Category colours, brighter than the basemap so places stand out the way people expect from a street map.
// Each family shares one colour: food is orange, shops are blue, nature is green, health is red.
const colors = {
  food: '#d9650b',
  shopping: '#2f6bd3',
  lodging: '#c2457c',
  nature: '#23874a',
  transit: '#3a5fb0',
  airport: '#4a6fa8',
  hospital: '#d0352c',
  health: '#d2465a',
  sights: '#0f8581',
  civic: '#4d6f8c',
  education: '#6656b8',
  school: '#6656b8',
  services: '#5f6b78',
  parking: '#4a6aa6',
  worship: '#6a6f78',
  generic: '#68757d',
};

function category(glyph: IconNode, color: string, zoom: number, kinds: string[], landmarkZoom?: number) {
  const style = { glyph, color, zoom, landmarkZoom };
  for (const kind of kinds) styles.set(kind, style);
}

category(BedDouble, colors.lodging, 14, ['hotel', 'motel', 'hostel', 'guest_house', 'resort']);
category(Utensils, colors.food, 14.5, ['restaurant']);
category(Utensils, colors.food, 15, ['fast_food', 'food_court']);
category(Beer, colors.food, 14.75, ['bar', 'pub', 'biergarten']);
category(Coffee, colors.food, 14.5, ['cafe', 'coffee_shop', 'tea']);
category(Croissant, colors.food, 14.5, ['bakery']);
category(IceCreamCone, colors.food, 14.5, ['ice_cream']);
category(Trees, colors.nature, 13.25, ['park'], 11.5);
category(Trees, colors.nature, 12.5, ['nature_reserve', 'national_park'], 10.75);
category(Trees, colors.nature, 14, ['golf_course', 'camp_site', 'garden']);
category(Trees, colors.nature, 15, ['playground']);
category(TramFront, colors.transit, 12.75, ['station', 'railway_station', 'ferry_terminal'], 12.25);
category(TramFront, colors.transit, 13.5, ['tram_stop', 'light_rail']);
category(BusFront, colors.transit, 16, ['bus_station', 'bus_stop', 'platform', 'stop', 'stop_position']);
category(Plane, colors.airport, 12.75, ['aerodrome', 'airport'], 10.5);
category(Plane, colors.airport, 14, ['terminal']);
category(ShoppingBag, colors.shopping, 13.25, ['mall'], 12);
category(ShoppingBag, colors.shopping, 14, ['marketplace']);
category(ShoppingBag, colors.shopping, 14, ['department_store']);
category(ShoppingCart, colors.shopping, 14, ['supermarket']);
category(ShoppingCart, colors.shopping, 15, ['convenience']);
category(ShoppingBag, colors.shopping, 15, ['cannabis', 'charity', 'e-cigarette', 'second_hand', 'sports', 'tobacco', 'variety_store']);
category(Shirt, colors.shopping, 15, ['clothes']);
category(BookOpen, colors.shopping, 15, ['books']);
category(Sofa, colors.shopping, 15, ['furniture', 'interior_decoration']);
category(Beef, colors.shopping, 15, ['butcher']);
category(Wine, colors.shopping, 15, ['alcohol']);
category(Glasses, colors.shopping, 17.5, ['optician']);
category(Flower2, colors.shopping, 17.5, ['florist', 'garden_centre']);
category(Scissors, colors.shopping, 17.5, ['hairdresser', 'tailor']);
category(Footprints, colors.shopping, 17.5, ['shoes', 'shoe_repair']);
category(Sparkles, colors.shopping, 17.5, ['beauty', 'cosmetics']);
category(Gem, colors.shopping, 17.5, ['jewelry']);
category(Gift, colors.shopping, 17.5, ['gift']);
category(PawPrint, colors.shopping, 17.5, ['pet', 'pet_grooming', 'animal_boarding']);
category(Smartphone, colors.shopping, 17.5, ['mobile_phone', 'electronics']);
category(Hammer, colors.shopping, 17.5, ['hardware', 'doityourself']);
category(WashingMachine, colors.shopping, 17.5, ['laundry', 'dry_cleaning']);
category(Fuel, colors.services, 17.5, ['fuel']);
category(CarFront, colors.services, 17.5, ['car', 'car_rental']);
category(Wrench, colors.services, 17.5, ['car_repair', 'car_parts', 'tyres']);
category(Droplets, colors.services, 17.5, ['car_wash']);
category(hospitalSign, colors.hospital, 12.5, ['hospital'], 11.5);
category(Plus, colors.health, 14.5, ['clinic']);
category(Plus, colors.health, 15, ['doctors', 'dentist']);
category(Pill, colors.health, 15, ['pharmacy', 'chemist']);
category(Library, colors.civic, 14, ['library']);
category(BookOpen, colors.civic, 14, ['community_centre']);
category(PawPrint, colors.sights, 12, ['zoo'], 10.75);
category(Camera, colors.sights, 12, ['aquarium', 'theme_park'], 10.75);
category(Camera, colors.sights, 13.5, ['attraction'], 11.75);
category(Camera, colors.sights, 14.5, ['viewpoint', 'artwork']);
category(Landmark, colors.sights, 13.25, ['museum'], 12);
category(Trophy, colors.sights, 13.25, ['stadium'], 12);
category(Film, colors.sights, 14, ['cinema']);
category(Drama, colors.sights, 14, ['theatre']);
category(Palette, colors.sights, 14, ['gallery', 'arts_centre']);
category(Landmark, colors.sights, 14, ['memorial', 'monument']);
category(Landmark, colors.worship, 14, ['place_of_worship']);
category(GraduationCap, colors.education, 12.75, ['university'], 11.25);
category(GraduationCap, colors.education, 13.5, ['college']);
category(GraduationCap, colors.school, 14.5, ['school', 'kindergarten']);
category(Baby, colors.school, 17.5, ['childcare']);
category(Bike, colors.nature, 15, ['sports_centre', 'fitness_centre', 'bicycle_rental']);
category(Building2, colors.services, 16, ['building', 'office']);
category(Mail, colors.services, 16, ['post_office']);
category(Banknote, colors.services, 16, ['bank']);
category(parkingSign, colors.parking, 17.5, ['parking']);

const tileOnlySymbols = new Map<string, Pick<SymbolStyle, 'glyph' | 'color'>>([
  ['animal', { glyph: PawPrint, color: colors.sights }],
  ['beach', { glyph: Umbrella, color: colors.nature }],
  ['bench', { glyph: Armchair, color: colors.nature }],
  ['drinking_water', { glyph: Droplets, color: colors.transit }],
  ['forest', { glyph: Trees, color: colors.nature }],
  ['marina', { glyph: Sailboat, color: colors.transit }],
  ['peak', { glyph: Mountain, color: colors.nature }],
  ['toilets', { glyph: Toilet, color: colors.services }],
  ['townhall', { glyph: Landmark, color: colors.services }],
]);

const generic: SymbolStyle = { glyph: Circle, color: colors.generic, zoom: 17.5 };
const campusBuilding: SymbolStyle = { glyph: GraduationCap, color: colors.education, zoom: 15.75 };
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

/** The glyph and colour a kind is drawn with, the same on the map, in lists and on the place page. */
export function poiSymbol(kind: string, campus?: true): Pick<SymbolStyle, 'glyph' | 'color'> {
  if (campus && kind === 'building') return campusBuilding;
  return styles.get(kind) ?? tileOnlySymbols.get(kind) ?? generic;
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

/** The glyph drawn inside a place's pin: a line icon, or a single character for some faiths. */
export function poiGlyph({ kind, campus, religion }: Pick<Place, 'kind' | 'campus' | 'religion'>): { icon: IconNode } | { character: string } {
  const faith = kind === 'place_of_worship' ? religion ?? '' : '';
  const character = worshipCharacters.get(faith);
  return character ? { character } : { icon: worshipIcons.get(faith) ?? poiSymbol(kind, campus).glyph };
}

export function poiIcon(place: Pick<Place, 'kind' | 'campus' | 'religion'>) {
  const glyph = poiGlyph(place);
  const icon = createElement('icon' in glyph ? glyph.icon : [], { class: 'lucide', 'aria-hidden': 'true' });
  if ('character' in glyph) {
    const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    text.setAttribute('x', '12');
    text.setAttribute('y', '12');
    text.setAttribute('text-anchor', 'middle');
    text.setAttribute('dominant-baseline', 'central');
    text.setAttribute('font-size', '21');
    text.setAttribute('fill', 'currentColor');
    text.setAttribute('stroke', 'none');
    text.textContent = glyph.character;
    icon.append(text);
  }
  return icon;
}

const svgNamespace = 'http://www.w3.org/2000/svg';

// Wayline's pin: a rounded-square head with a short tail, in a 30 by 36 frame. The head is centred on (15, 14.5).
export const pinOutlinePath = 'M11 1.5H19A9 9 0 0 1 28 10.5V18.5A9 9 0 0 1 19 27.5H18.7L16.3 33.1A1.4 1.4 0 0 1 13.7 33.1L11.3 27.5H11A9 9 0 0 1 2 18.5V10.5A9 9 0 0 1 11 1.5Z';
/** A soft shadow where the tail meets the ground. */
export const pinShadow = { cx: 15, cy: 34.4, rx: 4.2, ry: 1.3 };

export function poiPinSymbol(place: Pick<Place, 'kind' | 'campus' | 'religion'>, glyph = poiIcon(place)) {
  const frame = document.createElementNS(svgNamespace, 'svg');
  frame.setAttribute('viewBox', '0 0 30 36');
  frame.setAttribute('aria-hidden', 'true');
  const outline = document.createElementNS(svgNamespace, 'path');
  outline.setAttribute('class', 'map-pin-outline');
  outline.setAttribute('d', pinOutlinePath);
  const shadow = document.createElementNS(svgNamespace, 'ellipse');
  shadow.setAttribute('class', 'map-pin-shadow');
  for (const [key, value] of Object.entries(pinShadow)) shadow.setAttribute(key, String(value));
  shadow.setAttribute('fill', '#000');
  shadow.setAttribute('fill-opacity', '0.2');
  glyph.setAttribute('x', '7');
  glyph.setAttribute('y', '6.5');
  glyph.setAttribute('width', '16');
  glyph.setAttribute('height', '16');
  frame.append(shadow, outline, glyph);
  if (place.kind === 'parking') {
    const badge = document.createElementNS(svgNamespace, 'circle');
    badge.setAttribute('class', 'parking-pin-badge');
    badge.setAttribute('cx', '15');
    badge.setAttribute('cy', '14.5');
    badge.setAttribute('r', '10');
    frame.insertBefore(badge, glyph);
  }
  if (place.kind === 'bus_stop') {
    const badge = document.createElementNS(svgNamespace, 'rect');
    badge.setAttribute('class', 'bus-stop-badge');
    badge.setAttribute('x', '4.5');
    badge.setAttribute('y', '4');
    badge.setAttribute('width', '21');
    badge.setAttribute('height', '21');
    badge.setAttribute('rx', '5');
    frame.insertBefore(badge, glyph);
  }
  return frame;
}

export const tilePoiPixelRatio = 2;

export async function tilePoiImages() {
  const kinds = new Set([...styles.keys(), ...tileOnlySymbols.keys(), '']);
  return Promise.all([...kinds].filter((kind) => kind !== 'park').map(async (kind) => {
    const { glyph, color } = poiSymbol(kind);
    const icon = createElement(glyph, { color: '#fff', 'stroke-width': 2.25 });
    const pin = poiPinSymbol({ kind }, icon);
    const outline = pin.querySelector('.map-pin-outline')!;
    outline.setAttribute('fill', color);
    outline.setAttribute('stroke', '#fff');
    outline.setAttribute('stroke-width', '2');
    outline.setAttribute('stroke-linejoin', 'round');
    // Tile pins use the same silhouette for each category, anchored at the mapped point.
    pin.querySelector('.bus-stop-badge, .parking-pin-badge')?.remove();
    const image = new Image(44, 52);
    pin.setAttribute('width', String(image.width));
    pin.setAttribute('height', String(image.height));
    image.src = 'data:image/svg+xml,' + encodeURIComponent(new XMLSerializer().serializeToString(pin));
    await image.decode();
    return { kind, id: 'wayline-poi-' + (kind || 'default'), image };
  }));
}
