// Kinds of transit service, line chips and platforms for station pages. Pure functions so tests can run
// them without a browser. Everything comes from the timetable feed (MOTIS stop times), so it works for any
// operator and city.
import type { Departure } from './motis';

export type ServiceKind = 'rail' | 'metro' | 'light-rail' | 'bus' | 'ferry' | 'cable' | 'air' | 'other';

/** Kinds in the order a station page lists them: the larger, less frequent services first. */
export const serviceKinds: readonly ServiceKind[] = ['rail', 'metro', 'light-rail', 'bus', 'ferry', 'cable', 'air', 'other'];

export const serviceKindLabels: Record<ServiceKind, { group: string; tab: string; icon: string }> = {
  rail: { group: 'Trains', tab: 'Train', icon: 'train-front' },
  metro: { group: 'Metro and subway', tab: 'Metro', icon: 'train-front-tunnel' },
  'light-rail': { group: 'Light rail and trams', tab: 'Light rail', icon: 'tram-front' },
  bus: { group: 'Buses', tab: 'Bus', icon: 'bus-front' },
  ferry: { group: 'Ferries', tab: 'Ferry', icon: 'ship' },
  cable: { group: 'Cable cars and funiculars', tab: 'Cable car', icon: 'cable-car' },
  air: { group: 'Flights', tab: 'Flight', icon: 'plane' },
  other: { group: 'Other services', tab: 'Other', icon: 'route' },
};

const modeKinds: Record<string, ServiceKind> = {
  RAIL: 'rail', HIGHSPEED_RAIL: 'rail', LONG_DISTANCE: 'rail', NIGHT_RAIL: 'rail', REGIONAL_FAST_RAIL: 'rail',
  REGIONAL_RAIL: 'rail', SUBURBAN: 'rail',
  SUBWAY: 'metro', METRO: 'metro',
  TRAM: 'light-rail',
  BUS: 'bus', COACH: 'bus',
  FERRY: 'ferry',
  FUNICULAR: 'cable', AERIAL_LIFT: 'cable', AREAL_LIFT: 'cable', CABLE_CAR: 'cable',
  AIRPLANE: 'air',
};

/** The GTFS route_type, basic or extended, as a kind of service. */
function routeTypeKind(type: number): ServiceKind | undefined {
  const basic: Record<number, ServiceKind> = {
    0: 'light-rail', 1: 'metro', 2: 'rail', 3: 'bus', 4: 'ferry', 5: 'cable', 6: 'cable', 7: 'cable', 11: 'bus', 12: 'metro',
  };
  if (type in basic) return basic[type];
  if (type >= 100 && type < 200) return 'rail';
  if (type >= 200 && type < 300) return 'bus';
  if (type >= 400 && type < 500) return 'metro';
  if (type >= 700 && type < 900) return 'bus';
  if (type >= 900 && type < 1000) return 'light-rail';
  if (type === 1000 || type === 1200) return 'ferry';
  if (type === 1100) return 'air';
  if (type >= 1300 && type < 1500) return 'cable';
}

export function serviceKind(row: Pick<Departure, 'mode' | 'routeType'>): ServiceKind {
  return modeKinds[row.mode] ?? (row.routeType != null ? routeTypeKind(row.routeType) : undefined) ?? 'other';
}

/** `RRGGBB` or `#RRGGBB` from a feed, as `#rrggbb`; anything else is ignored. */
export function hexColor(value?: string) {
  const match = /^#?([0-9a-f]{6})$/i.exec(value?.trim() ?? '');
  return match ? '#' + match[1].toLowerCase() : undefined;
}

function luminance(hex: string) {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

export function contrastRatio(a: string, b: string) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * The line's own colours from the feed. The feed's text colour is kept when it is readable on the line colour
 * (WCAG AA, 4.5:1); otherwise white or black text, whichever reads better.
 */
export function lineColors(routeColor?: string, routeTextColor?: string) {
  const background = hexColor(routeColor);
  if (!background) return;
  const given = hexColor(routeTextColor);
  if (given && given !== background && contrastRatio(background, given) >= 4.5) return { background, color: given };
  const color = contrastRatio(background, '#ffffff') >= contrastRatio(background, '#000000') ? '#ffffff' : '#000000';
  return { background, color };
}

/** "Platform 3" for a bare track, the feed's own words when it already names the kind ("Bay A", "Track 2"). */
export function platformLabel(track?: string) {
  const value = track?.trim();
  if (!value) return;
  return /^\p{L}{2,}\s/u.test(value) ? value : 'Platform ' + value;
}

/** The platform a departure leaves from, and the timetabled one when live data moved it. */
export function departurePlatform(row: Pick<Departure, 'place'>) {
  const label = platformLabel(row.place.track ?? row.place.scheduledTrack);
  if (!label) return;
  const scheduled = row.place.scheduledTrack?.trim();
  const live = row.place.track?.trim();
  const changedFrom = scheduled && live && scheduled !== live ? platformLabel(scheduled) : undefined;
  return { label, changedFrom };
}

export type StationLine = { key: string; name: string; longName?: string; colors?: { background: string; color: string };
  sample: Departure };
export type StationLineGroup = { kind: ServiceKind; lines: StationLine[] };

export function lineName(row: Pick<Departure, 'routeShortName' | 'displayName' | 'routeLongName'>) {
  return row.routeShortName || row.displayName || row.routeLongName || '';
}

/** The lines that serve a station, grouped by kind of service, each kind and line listed once. */
export function groupStationLines(rows: readonly Departure[]): StationLineGroup[] {
  const groups = new Map<ServiceKind, Map<string, StationLine>>();
  for (const row of rows) {
    const name = lineName(row);
    if (!name) continue;
    const kind = serviceKind(row);
    const lines = groups.get(kind) ?? new Map<string, StationLine>();
    groups.set(kind, lines);
    const key = (row.agencyName ?? '') + '|' + (row.routeId || name);
    if (!lines.has(key)) {
      lines.set(key, { key, name, longName: row.routeLongName || undefined,
        colors: lineColors(row.routeColor, row.routeTextColor), sample: row });
    }
  }
  return serviceKinds.filter((kind) => groups.has(kind)).map((kind) => ({
    kind,
    lines: [...groups.get(kind)!.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true })),
  }));
}

/** The kinds of service among some departures, in station-page order. */
export function departureKinds(rows: readonly Pick<Departure, 'mode' | 'routeType'>[]) {
  const present = new Set(rows.map(serviceKind));
  return serviceKinds.filter((kind) => present.has(kind));
}
