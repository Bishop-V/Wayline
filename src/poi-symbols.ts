import {
  Armchair, Baby, Backpack, Banknote, Bath, BedDouble, Beer, Bike, Blinds, BookOpen, Building2, BusFront, Cake,
  Camera, Candy, CarFront, Caravan, Castle, Clapperboard, Coffee, CookingPot, Croissant, CupSoda, Dice3, Dices, DoorOpen, Drama,
  Droplets, Dumbbell, Ear, Factory, Feather, Film, Fish, Flame, Flower, Flower2, Footprints, Fuel, Gamepad2, Gavel, Gem, Gift,
  GlassWater, Glasses, GraduationCap, Guitar, Hammer, HandCoins, HandHeart, IceCreamCone, Info, Key, Lamp, Landmark,
  LandPlot, Laptop, Leaf, Library, Luggage, Mail, MapPin, Martini, Milk, MoonStar, Mountain, Music, Newspaper, Nut, Package,
  PaintBucket, Paintbrush, Palette, PawPrint, PenTool, PencilRuler, Pill, Plane, PlugZap, Plus, Printer, Sailboat, Scooter, Ship,
  Sandwich, Scissors, Shield, Shirt, ShoppingBag, ShoppingCart, Siren, Smartphone, Snowflake, Sofa, Sparkles,
  Speaker, Sprout, Stethoscope, Store, Target, Tent, Ticket, Toilet, ToyBrick, Tractor, TramFront, TreePine, Trees, Trophy,
  Umbrella, Utensils, Warehouse, WashingMachine, Watch, Waves, Wheat, Wine, Wrench, createElement,
} from 'lucide';
import type { IconNode } from 'lucide';
import type { Place } from './places';

type SymbolStyle = { glyph: IconNode; color: string; zoom: number; landmarkZoom?: number };
const styles = new Map<string, SymbolStyle>();
const parkingSign: IconNode = [['path', { d: 'M8 20V4h5a4.5 4.5 0 0 1 0 9H8' }]];
const hospitalSign: IconNode = [['path', { d: 'M6 4v16M18 4v16M6 12h12' }]];
// A cash machine as Google Maps draws it: the dispenser slot with a banknote coming out of it.
const cashMachine: IconNode = [
  ['rect', { x: '3', y: '3.5', width: '18', height: '6.5', rx: '1.5' }],
  ['path', { d: 'M7 10v9a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-9' }],
  ['circle', { cx: '12', cy: '15', r: '1.75' }],
];
// A bridge: the deck on two piers with an arch underneath. Drawn for Wayline, not copied from Google's icon.
const bridgeSign: IconNode = [
  ['path', { d: 'M2 9h20' }],
  ['path', { d: 'M5 9v11M19 9v11' }],
  ['path', { d: 'M5 20a7 7 0 0 1 14 0' }],
  ['path', { d: 'M9 9v3.5M12 9v3M15 9v3.5' }],
];

// A building with a flag on its roof, for arenas, stadiums and event centres. Drawn for Wayline.
const venueSign: IconNode = [
  ['path', { d: 'M4 21V11h16v10' }],
  ['path', { d: 'M2 21h20' }],
  ['path', { d: 'M12 11V3h5l-1.5 2 1.5 2h-5' }],
  ['path', { d: 'M10 21v-5h4v5' }],
];
// A hiker with a backpack and a walking stick, for trailheads. Drawn for Wayline.
const hikerSign: IconNode = [
  ['circle', { cx: '11', cy: '4', r: '2' }],
  ['path', { d: 'M11 7.5 10 13l3 3v5' }],
  ['path', { d: 'M10 13l-2 8' }],
  ['path', { d: 'M10.5 9 7.5 12' }],
  ['path', { d: 'M7 11v10' }],
  ['rect', { x: '12.5', y: '7.5', width: '4', height: '6', rx: '1.5' }],
];

// Category colours, brighter than the basemap so places stand out the way people expect from a street map.
// Each family shares one colour: food is orange, shops are blue, nature is green, health is red.
const colors = {
  food: '#d9650b',
  shopping: '#2f6bd3',
  lodging: '#c2457c',
  nature: '#23874a',
  transit: '#3a5fb0',
  // Stops, stations, docks and bikes share one slate, apart from the blue of search results and shops.
  stop: '#4a6276',
  airport: '#4a6fa8',
  hospital: '#d0352c',
  health: '#d2465a',
  sights: '#0f8581',
  civic: '#4d6f8c',
  education: '#6656b8',
  school: '#6656b8',
  services: '#5f6b78',
  // Google Maps marks cash machines in a blue violet of their own.
  cash: '#5c6bc0',
  // Google Maps puts casinos, event centres, historic landmarks, museums, galleries and theatres in a purple family;
  // this violet is Wayline's own.
  attractions: '#8a4bc2',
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
category(TreePine, colors.nature, 12.5, ['nature_reserve'], 10.75);
category(Trees, colors.nature, 12.5, ['national_park'], 10.75);
category(LandPlot, colors.nature, 14, ['golf_course']);
category(Tent, colors.nature, 14, ['camp_site']);
category(hikerSign, colors.nature, 15, ['trailhead'], 13.5);
// Small gardens and playgrounds come in with the shops, not before the cafés around them.
category(Trees, colors.nature, 15, ['garden', 'dog_park', 'playground']);
category(TramFront, colors.stop, 12.75, ['station', 'railway_station'], 12.25);
category(Ship, colors.stop, 12.75, ['ferry_terminal'], 12.25);
category(TramFront, colors.stop, 13.5, ['tram_stop', 'light_rail']);
category(BusFront, colors.stop, 16, ['bus_station', 'bus_stop', 'platform', 'stop', 'stop_position']);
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
category(Store, colors.shopping, 15, ['butcher']);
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
category(CarFront, colors.shopping, 17.5, ['car']);
category(CarFront, colors.services, 17.5, ['car_rental']);
category(Wrench, colors.shopping, 17.5, ['car_parts', 'tyres']);
category(Wrench, colors.services, 17.5, ['car_repair']);
category(Droplets, colors.services, 17.5, ['car_wash']);
category(hospitalSign, colors.hospital, 12.5, ['hospital'], 11.5);
category(Plus, colors.health, 14.5, ['clinic']);
category(Plus, colors.health, 15, ['doctors', 'dentist']);
category(Pill, colors.health, 15, ['pharmacy', 'chemist']);
category(Library, colors.civic, 14, ['library']);
category(BookOpen, colors.civic, 14, ['community_centre']);
category(PawPrint, colors.nature, 12, ['zoo'], 10.75);
category(Camera, colors.sights, 12, ['aquarium', 'theme_park'], 10.75);
category(Camera, colors.sights, 13.5, ['attraction'], 11.75);
category(Camera, colors.sights, 14.5, ['viewpoint']);
// Street art and small sculptures are everywhere downtown, so only well-known ones show before street level.
category(Camera, colors.sights, 17, ['artwork'], 15);
category(Landmark, colors.attractions, 13.25, ['museum'], 12);
category(venueSign, colors.attractions, 13.25, ['stadium'], 12);
category(Film, colors.sights, 14, ['cinema']);
category(Drama, colors.attractions, 14, ['theatre']);
category(Palette, colors.attractions, 14, ['gallery', 'arts_centre']);
category(Castle, colors.attractions, 14, ['monument', 'castle', 'fort', 'ruins', 'archaeological_site', 'ship'], 13);
// Other historic places are often just old houses, so they wait a little longer.
category(Castle, colors.attractions, 15, ['historic'], 13.5);
// Named memorials include small plaques, so they come in late unless they are well known.
category(Castle, colors.attractions, 16, ['memorial'], 14);
// Churches and temples are everywhere, so they come in late and make way for other places, as on Google Maps.
category(Landmark, colors.worship, 16, ['place_of_worship']);
// First Nations reserves and other Indigenous lands. They show as a name, like a city; the icon is for lists.
category(Feather, colors.civic, 12, ['aboriginal_lands']);
category(GraduationCap, colors.education, 12.75, ['university'], 11.25);
category(GraduationCap, colors.education, 13.5, ['college']);
category(GraduationCap, colors.school, 14.5, ['school', 'kindergarten']);
category(Baby, colors.school, 17.5, ['childcare']);
category(Dumbbell, colors.nature, 15, ['sports_centre', 'fitness_centre']);
category(Bike, colors.stop, 15, ['bicycle_rental']);
category(Scooter, colors.stop, 17, ['kick-scooter_rental']);
category(CarFront, colors.stop, 16, ['car_sharing']);
category(Wrench, colors.stop, 17, ['bicycle_repair_station']);
category(Building2, colors.services, 16, ['building', 'office']);
category(Mail, colors.services, 16, ['post_office']);
category(Banknote, colors.services, 16, ['bank']);
category(parkingSign, colors.parking, 17.5, ['parking', 'parking_entrance', 'parking_space']);

// Lucide has no lotus, the usual sign for a spa, so Wayline draws its own in the same stroke style.
const lotus: IconNode = [
  ['path', { d: 'M12 4.5c-2 2.2-3 4.6-3 7s1.2 4.4 3 5.5c1.8-1.1 3-3.1 3-5.5s-1-4.8-3-7Z' }],
  ['path', { d: 'M9.6 16.7C6.8 16.6 4 14.6 3 10.8c2.3 0 4.4.8 5.9 2.2' }],
  ['path', { d: 'M14.4 16.7c2.8-.1 5.6-2.1 6.6-5.9-2.3 0-4.4.8-5.9 2.2' }],
  ['path', { d: 'M5 20h14' }],
];

// Everyday shops and services, so each has its own sign rather than the plain fallback.
category(lotus, colors.shopping, 17.5, ['massage', 'spa', 'tanning', 'tanning_salon', 'nail_salon', 'sauna']);
category(PencilRuler, colors.shopping, 17.5, ['stationery', 'office_supplies']);
category(Printer, colors.shopping, 17.5, ['copyshop', 'printer_ink', 'printing']);
category(Laptop, colors.shopping, 17.5, ['computer']);
category(PlugZap, colors.shopping, 17.5, ['electrical']);
category(Lamp, colors.shopping, 17.5, ['lighting']);
category(Music, colors.shopping, 17.5, ['music']);
category(Guitar, colors.shopping, 17.5, ['musical_instrument']);
category(Speaker, colors.shopping, 17.5, ['hifi', 'radiotechnics']);
category(Clapperboard, colors.shopping, 17.5, ['video']);
category(Gamepad2, colors.shopping, 17.5, ['video_games']);
category(Dices, colors.shopping, 17.5, ['games', 'bookmaker', 'lottery']);
category(ToyBrick, colors.shopping, 17.5, ['toys', 'model', 'anime', 'collector']);
category(Watch, colors.shopping, 17.5, ['watches']);
category(Paintbrush, colors.shopping, 17.5, ['art', 'craft', 'frame']);
category(PaintBucket, colors.shopping, 17.5, ['paint']);
category(Key, colors.shopping, 17.5, ['locksmith']);
category(Ticket, colors.shopping, 17.5, ['ticket']);
category(Luggage, colors.shopping, 17.5, ['travel_agency']);
category(Candy, colors.shopping, 17.5, ['confectionery', 'chocolate']);
category(Cake, colors.food, 15, ['pastry']);
category(Coffee, colors.shopping, 17.5, ['coffee']);
category(Fish, colors.shopping, 17.5, ['seafood', 'fishing']);
category(Leaf, colors.shopping, 17.5, ['greengrocer', 'health_food', 'herbalist', 'farm', 'nutrition_supplements']);
category(Sandwich, colors.shopping, 17.5, ['deli']);
category(Milk, colors.shopping, 17.5, ['dairy', 'cheese']);
category(CupSoda, colors.shopping, 17.5, ['beverages']);
category(GlassWater, colors.shopping, 17.5, ['water']);
category(Snowflake, colors.shopping, 17.5, ['frozen_food']);
category(Nut, colors.shopping, 17.5, ['nuts']);
category(Store, colors.shopping, 17.5, ['spices']);
category(Wheat, colors.shopping, 17.5, ['agrarian']);
category(Newspaper, colors.shopping, 17.5, ['newsagent', 'kiosk']);
category(Store, colors.shopping, 17.5, ['general', 'country_store', 'outpost']);
category(Warehouse, colors.shopping, 17.5, ['wholesale', 'trade', 'storage_rental']);
category(Bike, colors.shopping, 17.5, ['bicycle', 'motorcycle']);
category(Wrench, colors.services, 17.5, ['motorcycle_repair', 'repair', 'vehicle_inspection']);
category(Camera, colors.shopping, 17.5, ['camera', 'photo']);
category(BedDouble, colors.shopping, 17.5, ['bed', 'household_linen']);
category(Blinds, colors.shopping, 17.5, ['curtain', 'window_blind']);
category(Scissors, colors.shopping, 17.5, ['fabric', 'sewing', 'wigs', 'hairdresser_supply']);
category(CookingPot, colors.shopping, 17.5, ['kitchen', 'houseware', 'appliance']);
category(Sofa, colors.shopping, 17.5, ['carpet', 'flooring', 'tiles']);
category(DoorOpen, colors.shopping, 17.5, ['doors']);
category(Bath, colors.shopping, 17.5, ['bathroom_furnishing']);
category(Flame, colors.shopping, 17.5, ['candles', 'fireplace']);
category(PenTool, colors.shopping, 17.5, ['tattoo', 'piercing']);
category(Sparkles, colors.shopping, 17.5, ['perfumery']);
category(Baby, colors.shopping, 17.5, ['baby_goods']);
category(Backpack, colors.shopping, 17.5, ['bag', 'leather', 'fashion_accessories']);
category(Tent, colors.shopping, 17.5, ['outdoor']);
category(Waves, colors.shopping, 17.5, ['water_sports', 'scuba_diving', 'swimming_pool']);
category(HandCoins, colors.shopping, 17.5, ['pawnbroker', 'gold_buyer']);
category(HandCoins, colors.services, 17.5, ['money_lender', 'money_transfer', 'bureau_de_change']);
category(Gift, colors.shopping, 17.5, ['party']);
category(Trophy, colors.shopping, 17.5, ['trophy']);
category(Smartphone, colors.shopping, 17.5, ['mobile_phone_accessories', 'telecommunication']);
category(Ear, colors.health, 17.5, ['hearing_aids']);
category(Stethoscope, colors.health, 17.5, ['medical_supply']);
category(Stethoscope, colors.health, 15, ['veterinary']);
category(Hammer, colors.shopping, 17.5, ['tool_hire']);
category(Package, colors.shopping, 17.5, ['rental']);
category(Tractor, colors.shopping, 17.5, ['groundskeeping']);
category(Sprout, colors.shopping, 17.5, ['garden_furniture']);
category(Caravan, colors.shopping, 17.5, ['caravan']);
category(Flower, colors.services, 17.5, ['funeral_directors']);
category(Target, colors.shopping, 17.5, ['hunting', 'weapons']);
category(Martini, colors.food, 15, ['nightclub']);
category(Dice3, colors.attractions, 15, ['casino'], 13.5);
category(Dices, colors.sights, 15, ['adult_gaming_centre', 'amusement_arcade', 'escape_game']);
category(Dumbbell, colors.nature, 15, ['sports_hall', 'dance', 'ice_rink', 'bowling_alley', 'trampoline_park', 'indoor_play']);
category(Waves, colors.nature, 15, ['water_park']);
category(cashMachine, colors.cash, 17.5, ['atm']);
category(Banknote, colors.services, 17.5, ['payment_centre']);
category(PlugZap, colors.services, 17.5, ['charging_station']);
category(Bike, colors.stop, 17.5, ['bicycle_parking']);
// Grey like Google's bridge pins; a bridge with a Wikidata link is a landmark and shows earlier.
category(bridgeSign, colors.services, 16, ['bridge'], 14.5);
category(Siren, colors.civic, 15, ['police', 'fire_station']);
category(Gavel, colors.civic, 15, ['courthouse']);
category(Shield, colors.civic, 16, ['ranger_station']);
category(HandHeart, colors.civic, 16, ['social_facility', 'social_centre', 'animal_shelter']);
// Signs, boards and information points: a small round badge close in, not a pin.
category(Info, colors.sights, 17, ['information']);
category(venueSign, colors.attractions, 15, ['conference_centre', 'events_venue', 'exhibition_centre'], 13.5);
category(Building2, colors.services, 16, ['studio', 'research_institute']);
category(Factory, colors.services, 16, ['industrial', 'works']);
category(Package, colors.services, 17.5, ['parcel_locker']);
category(BookOpen, colors.services, 17.5, ['public_bookcase']);
category(TramFront, colors.stop, 17.5, ['subway_entrance', 'train_station_entrance']);
category(Trees, colors.nature, 15, ['recreation_ground', 'pitch', 'allotments']);
// The other kinds of shop are a shopfront in the shops' blue. A test holds this against all of them, since the list with
// every kind's name is too big to load before the app starts. An empty unit is no shop.
category(Store, colors.shopping, 17.5, ['antiques', 'bbq', 'boat', 'brewing_supplies', 'catalogue', 'erotic', 'esoteric', 'gas', 'honey',
  'military_surplus', 'pasta', 'pottery', 'psychic', 'pyrotechnics', 'religion', 'rice', 'vacuum_cleaner', 'wine']);

/**
 * Kinds with a name to search for but nothing to pin: streets, land and water, whose names the map writes itself,
 * stretches of shops, offices or industry, which are no one place, and
 * parking machines and phone boxes, of which one street can hold a dozen.
 */
const unpinnedKinds = new Set(['residential', 'pedestrian', 'living_street', 'service', 'unclassified', 'tertiary', 'secondary',
  'primary', 'trunk', 'motorway', 'footway', 'path', 'cycleway', 'steps', 'track', 'water', 'grass', 'peninsula', 'island', 'islet',
  'construction', 'retail', 'commercial', 'industrial', 'vending_machine', 'telephone']);

/** Whether a place of this kind gets a pin on the map by itself. Selected places and search results always have one. */
export const isPinnedKind = (kind: string) => !unpinnedKinds.has(kind);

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

// Places without a category of their own are nearly always shops or services, so the fallback is a shopfront.
const generic: SymbolStyle = { glyph: Store, color: colors.generic, zoom: 17.5 };
const unpinned: Pick<SymbolStyle, 'glyph' | 'color'> = { glyph: MapPin, color: colors.generic };
// A named building is just a building, even on a campus, so it gets a building sign and no school cap.
const campusBuilding: SymbolStyle = { glyph: Building2, color: colors.services, zoom: 15.75 };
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
  return styles.get(kind) ?? tileOnlySymbols.get(kind) ?? (unpinnedKinds.has(kind) ? unpinned : generic);
}

/** The colour of a kind's own category, or undefined for a kind with none, such as a town or an unknown tag. */
export function poiCategoryColor(kind: string, campus?: true) {
  if (campus && kind === 'building') return campusBuilding.color;
  return (styles.get(kind) ?? tileOnlySymbols.get(kind))?.color;
}

// Google Maps puts a kind line under the names of places to eat, shops and hotels, not under services,
// health care, schools or parks.
const subtitleColors = new Set<string>([colors.food, colors.shopping, colors.lodging]);

/** Whether a place of this kind gets the small line under its name saying what it is. */
export function hasKindLine(kind: string) {
  const style = styles.get(kind);
  return !!style && subtitleColors.has(style.color);
}

/**
 * Areas that nearly always sit inside a bigger park or field: off-leash dog areas and playgrounds. Google Maps names
 * the park around them first and shows these only close up, in smaller type, so a big one never takes the park's place.
 * This goes by kind alone, so it works the same in any city.
 */
export const innerAreaKinds = new Set(['dog_park', 'playground']);
/** However big an inner area is, it first shows at this zoom (MapLibre 14, Google 15). */
export const innerAreaZoom = 14;
/** An inner area's name, standing alone on its ground, is drawn at this fraction of a place name's size. */
export const innerAreaLabelScale = 0.85;

/** Below this zoom only landmarks, parks, stations and the like have pins. */
export const earlyKindsZoom = 14;
/** The kinds that can have a pin below `earlyKindsZoom`, going by kind and Wikidata link alone. */
export const earlyKinds: readonly string[] = [...styles]
  .filter(([, style]) => Math.min(style.zoom, style.landmarkZoom ?? style.zoom) < earlyKindsZoom).map(([kind]) => kind).sort();

export function poiMinZoom(place: Place) {
  const zoom = sizeMinZoom(place);
  return innerAreaKinds.has(place.kind) ? Math.max(zoom, innerAreaZoom) : zoom;
}

function sizeMinZoom(place: Place) {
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

// Small outdoor spots and places of worship make way for businesses when pins compete for room,
// as on Google Maps. Big gardens and parks still come first, because their size gives them an early zoom.
const yieldingKinds = new Set(['garden', 'dog_park', 'playground', 'place_of_worship', 'information', 'artwork', 'memorial', 'statue', 'fountain', 'bench']);

export function poiPriority(place: Pick<Place, 'kind' | 'campus'>, minZoom: number) {
  // An off-leash area or playground is placed after the park it sits in, so the park's name wins any overlap.
  if (innerAreaKinds.has(place.kind)) return 4;
  if (minZoom < 14) return 0;
  if (place.campus) return 1;
  if (yieldingKinds.has(place.kind)) return 4;
  if (minZoom < 15) return 2;
  return 3;
}

const transitKinds = new Set(['station', 'railway_station', 'ferry_terminal', 'tram_stop', 'light_rail', 'bus_station',
  'bus_stop', 'platform', 'stop', 'stop_position']);

/** A stop or station: its pin says enough without a name, and it is never left out to thin the map. */
export const isTransitKind = (kind: string) => transitKinds.has(kind);

/** Bikes, scooters and shared cars waiting to be picked up, and a station's doors. Their square badge says enough on the map. */
export const vehicleStandKinds = new Set(['subway_entrance', 'train_station_entrance', 'bicycle_rental', 'bicycle_parking', 'bicycle_repair_station',
  'kick-scooter_rental', 'car_sharing']);

/** Kinds drawn as a square badge rather than a pointed pin: everything you board or ride from. */
export const isBadgeKind = (kind: string) => transitKinds.has(kind) || vehicleStandKinds.has(kind);

/** Kinds drawn as a small round badge centred on the place, with no pointer and no name beside it. */
export const isRoundBadgeKind = (kind: string) => kind === 'information';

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
  return glyphIcon(poiGlyph(place));
}

/** An icon as an inline SVG: a drawn icon, or a character such as an emoji. */
export function glyphIcon(glyph: { icon: IconNode } | { character: string }) {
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

// Wayline's pin: a round head that narrows to a point, like the familiar map marker, in a 30 by 36 frame.
// The head is a circle of radius 12.5 centred on (15, 14.5), and the tip touches the ground at (15, 34.5).
export const pinOutlinePath = 'M15 34.5C13.4 30.9 2.5 24.6 2.5 14.5A12.5 12.5 0 0 1 27.5 14.5C27.5 24.6 16.6 30.9 15 34.5Z';
/** A soft, blurred shadow where the tail meets the ground, as under Google's pins. `blur` is the blur's spread. */
export const pinShadow = { cx: 15, cy: 34, rx: 4.4, ry: 1.5, blur: 1.1 };
const pinShadowFilter = 'wayline-pin-shadow';
/**
 * The selected place swaps its pin for a classic red map pin, as Google Maps does: a slimmer head on a longer point
 * with a dark red dot and no icon. It fills the same 30 by 36 frame with the same tip, so it never jumps or grows.
 */
export const selectedPinPath = 'M15 34.5C14 30 4 21.6 4 12.5A11 11 0 0 1 26 12.5C26 21.6 16 30 15 34.5Z';
export const selectedPinDot = { cx: 15, cy: 12.5, r: 4 };
export const selectedPinColors = { fill: '#ea4335', edge: '#b31412', dot: '#a50e0e' };

/**
 * A search with several results, such as a category search, shows each result that has room as a red pin with its
 * category's icon and name, as Google Maps does. Lower-ranked results with no room for a pin become this small red
 * dot instead, so every result still shows, and a dot grows into a pin once zooming in makes room. A search with one
 * result keeps Wayline's own pin. The dot is centred where a pin's head would be, in the same 30 by 36 frame, and
 * the map moves it down onto the place itself.
 */
export const resultPinColors = { fill: selectedPinColors.fill, edge: '#ffffff' };
export const resultDot = {
  cx: 15, cy: 14.5, r: 4.5, edge: 1.5, dotR: 1.75,
  fill: selectedPinColors.fill, edgeColor: '#ffffff', dot: selectedPinColors.dot,
};

/**
 * The small result dot as an svg element, with every colour set on it so it draws the same as a page element or an
 * image. With a size it is cropped to the dot, for a list; without one it fills a pin's 30 by 36 frame, for the map.
 */
export function resultDotSvg(size?: number) {
  const frame = document.createElementNS(svgNamespace, 'svg');
  const { cx, cy, r } = resultDot;
  const half = r + resultDot.edge;
  if (size === undefined) frame.setAttribute('viewBox', '0 0 30 36');
  else {
    frame.setAttribute('viewBox', `${cx - half} ${cy - half} ${half * 2} ${half * 2}`);
    frame.setAttribute('width', String(size));
    frame.setAttribute('height', String(size));
  }
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('class', 'result-dot');
  const circle = (radius: number, fill: string, stroke?: string) => {
    const element = document.createElementNS(svgNamespace, 'circle');
    element.setAttribute('cx', String(cx));
    element.setAttribute('cy', String(cy));
    element.setAttribute('r', String(radius));
    element.setAttribute('fill', fill);
    if (stroke) {
      element.setAttribute('stroke', stroke);
      element.setAttribute('stroke-width', String(resultDot.edge));
    }
    return element;
  };
  frame.append(circle(r, resultDot.fill, resultDot.edgeColor), circle(resultDot.dotR, resultDot.dot));
  return frame;
}

/** The soft shadow under a pin, with its blur kept in the svg so a pin drawn as an image is as soft as one on the page. */
function pinShadowParts() {
  const defs = document.createElementNS(svgNamespace, 'defs');
  const filter = document.createElementNS(svgNamespace, 'filter');
  filter.setAttribute('id', pinShadowFilter);
  filter.setAttribute('x', '-100%');
  filter.setAttribute('y', '-200%');
  filter.setAttribute('width', '300%');
  filter.setAttribute('height', '500%');
  const blur = document.createElementNS(svgNamespace, 'feGaussianBlur');
  blur.setAttribute('stdDeviation', String(pinShadow.blur));
  filter.append(blur);
  defs.append(filter);
  const shadow = document.createElementNS(svgNamespace, 'ellipse');
  shadow.setAttribute('class', 'map-pin-shadow');
  const { cx, cy, rx, ry } = pinShadow;
  for (const [key, value] of Object.entries({ cx, cy, rx, ry })) shadow.setAttribute(key, String(value));
  shadow.setAttribute('fill', '#000');
  shadow.setAttribute('fill-opacity', '0.28');
  shadow.setAttribute('filter', `url(#${pinShadowFilter})`);
  return [defs, shadow] as const;
}

/** The selected place's red pin: a slimmer head on a longer point with a dark red dot, played over the map as a place is picked. */
function selectedPinMarker() {
  const selected = document.createElementNS(svgNamespace, 'g');
  selected.setAttribute('class', 'selected-pin-marker');
  const head = document.createElementNS(svgNamespace, 'path');
  head.setAttribute('d', selectedPinPath);
  const dot = document.createElementNS(svgNamespace, 'circle');
  for (const [key, value] of Object.entries(selectedPinDot)) dot.setAttribute(key, String(value));
  selected.append(head, dot);
  return selected;
}

/** The red pin alone in the pins' 30 by 36 frame, for the grow and shrink played over the map. */
export function selectedPinSymbol(shadow: boolean) {
  const frame = document.createElementNS(svgNamespace, 'svg');
  frame.setAttribute('viewBox', '0 0 30 36');
  frame.setAttribute('aria-hidden', 'true');
  if (shadow) frame.append(...pinShadowParts());
  frame.append(selectedPinMarker());
  return frame;
}

function poiPinSymbol(place: Pick<Place, 'kind' | 'campus' | 'religion'>, glyph = poiIcon(place)) {
  const frame = document.createElementNS(svgNamespace, 'svg');
  frame.setAttribute('viewBox', '0 0 30 36');
  frame.setAttribute('aria-hidden', 'true');
  const outline = document.createElementNS(svgNamespace, 'path');
  outline.setAttribute('class', 'map-pin-outline');
  outline.setAttribute('d', pinOutlinePath);
  const [defs, shadow] = pinShadowParts();
  glyph.setAttribute('x', '7');
  glyph.setAttribute('y', '6.5');
  glyph.setAttribute('width', '16');
  glyph.setAttribute('height', '16');
  frame.append(defs, shadow, outline, glyph);
  return frame;
}

// A tile pin is the size of Wayline's own (poiMarkerSize in pin-placement.ts), so no pin changes size when one takes
// over from the other.
export const poiTileSize = { width: 26, height: 31 };

/** The markup for a tile pin's image. An image has no page styles, so the pin is coloured here. */
export function tilePoiSvg(kind: string, pixelRatio = 2) {
  const { glyph, color } = poiSymbol(kind);
  const icon = createElement(glyph, { color: '#fff', stroke: '#fff', 'stroke-width': 2.25 });
  const pin = poiPinSymbol({ kind }, icon);
  const outline = pin.querySelector('.map-pin-outline')!;
  outline.setAttribute('fill', color);
  outline.setAttribute('stroke', '#fff');
  outline.setAttribute('stroke-width', '2');
  outline.setAttribute('stroke-linejoin', 'round');
  // Tile pins use the same silhouette for each category, anchored at the mapped point.
  // The image is rastered at the map's pixel density, so the map draws it pixel for pixel.
  pin.setAttribute('width', String(Math.round(poiTileSize.width * pixelRatio)));
  pin.setAttribute('height', String(Math.round(poiTileSize.height * pixelRatio)));
  return new XMLSerializer().serializeToString(pin);
}

export async function tilePoiImages(pixelRatio: number) {
  const kinds = ['', ...new Set([...styles.keys(), ...tileOnlySymbols.keys()])].filter((kind, index, all) =>
    kind !== 'park' && all.indexOf(kind) === index);
  const glyphIds = new Map<unknown, number>();
  const byLook = new Map<string, Promise<{ id: string; image: HTMLImageElement }>>();
  const width = Math.round(poiTileSize.width * pixelRatio);
  const height = Math.round(poiTileSize.height * pixelRatio);
  return Promise.all(kinds.map(async (kind) => {
    const { glyph, color } = poiSymbol(kind);
    let glyphId = glyphIds.get(glyph);
    if (glyphId === undefined) {
      glyphId = glyphIds.size;
      glyphIds.set(glyph, glyphId);
    }
    const look = `${glyphId}:${color}`;
    let entry = byLook.get(look);
    if (!entry) {
      const id = 'wayline-poi-' + (kind || 'default');
      entry = (async () => {
        const image = new Image(width, height);
        image.src = 'data:image/svg+xml,' + encodeURIComponent(tilePoiSvg(kind, pixelRatio));
        await image.decode();
        return { id, image };
      })();
      byLook.set(look, entry);
    }
    const { id, image } = await entry;
    return { kind, id, image };
  }));
}
