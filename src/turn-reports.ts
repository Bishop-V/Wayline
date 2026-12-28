// Turns whose directions seemed wrong: which steps can be reported, and what the public note says. A note holds the
// turn, the instruction, the travel mode and the person's own words, never the route or its start, destination or time.
import type { Mode } from './motis';
import type { LonLat, OsrmStep } from './navigation-core';

export type Turn = { point: LonLat; instruction: string; mode: Mode };

const travelling: Record<Mode, string> = { CAR: 'driving', BIKE: 'cycling', WALK: 'walking', TRANSIT: 'transit' };

/** Where a step turns, or nothing for the first and last steps of a trip: those give away its start and destination. */
export function turnPoint({ maneuver }: OsrmStep): LonLat | undefined {
  return maneuver.type === 'depart' || maneuver.type === 'arrive' ? undefined : maneuver.location;
}

/** The whole public note. The note itself sits at the turn, so its text needs no address. */
export function turnNoteText({ instruction, mode }: Turn, words: string) {
  return `${words.trim()}\n\nDirections for ${travelling[mode]} said here: “${instruction}”\nSent from Wayline by a visitor.`;
}
