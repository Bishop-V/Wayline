// Kinds of transit service for station pages. The server says which kind each departure is, groups a station's lines and
// picks readable line colours (server/crates/wayline-transit), so this holds only the words and icons.
import type { Departure, ServiceKind } from './server-api';

/** Kinds in the order a station page lists them: the larger, less frequent services first. */
const serviceKinds: readonly ServiceKind[] = ['rail', 'metro', 'light-rail', 'bus', 'ferry', 'cable', 'air', 'other'];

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

/** The kinds of service among some departures, in station-page order. */
export function departureKinds(rows: readonly Pick<Departure, 'kind'>[]) {
  const present = new Set(rows.map((row) => row.kind));
  return serviceKinds.filter((kind) => present.has(kind));
}
