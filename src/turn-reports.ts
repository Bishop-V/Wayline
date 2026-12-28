// Turns whose directions seemed wrong: which steps can be reported, what the public note says, which turn a tap while
// travelling means, and the turns saved for after the trip. A note or a saved turn holds the turn, the instruction and
// the travel mode, never the route or its start, destination or time. Saved turns stay in this browser.
import type { Mode } from './motis';
import { distance } from './navigation-core';
import type { LonLat, NavTrip, OsrmStep } from './navigation-core';

export type Turn = { point: LonLat; instruction: string; mode: Mode };

const storageKey = 'wayline-turn-reports';
const mostSaved = 50;
const travelling: Record<Mode, string> = { CAR: 'driving', BIKE: 'cycling', WALK: 'walking', TRANSIT: 'transit' };
const listeners = new Set<() => void>();
/** What is saved when the browser keeps nothing, such as in private browsing. */
let unsaved: Turn[] | undefined;

export const travelWord = (mode: Mode) => travelling[mode];

/** Where a step turns, or nothing for the first and last steps of a trip: those give away its start and destination. */
export function turnPoint({ maneuver }: OsrmStep): LonLat | undefined {
  return maneuver.type === 'depart' || maneuver.type === 'arrive' ? undefined : maneuver.location;
}

/** The whole public note. The note itself sits at the turn, so its text needs no address. */
export function turnNoteText({ instruction, mode }: Turn, words: string) {
  return `${words.trim()}\n\nDirections for ${travelling[mode]} said here: “${instruction}”\nSent from Wayline by a visitor.`;
}

/** The turns just behind and just ahead of a step of a trip. */
export function turnsAround({ steps }: NavTrip, stepIndex: number, mode: Mode): Turn[] {
  const turns = steps.map(({ step }): Turn | undefined => {
    const point = turnPoint(step);
    const instruction = step.maneuver.instruction?.replace(/\.$/, '');
    return point && instruction ? { point, instruction, mode } : undefined;
  });
  const behind = turns.slice(0, stepIndex + 1).filter((turn) => turn !== undefined).at(-1);
  const ahead = turns.slice(stepIndex + 1).find((turn) => turn !== undefined);
  return [behind, ahead].filter((turn) => turn !== undefined);
}

/** The turn someone means when they tap at a point: the closest. */
export function nearestTurn(turns: readonly Turn[], point: LonLat) {
  return turns.reduce<Turn | undefined>((nearest, turn) =>
    nearest && distance(nearest.point, point) <= distance(turn.point, point) ? nearest : turn, undefined);
}

const isTurn = (value: Partial<Turn> | null): value is Turn => !!value
  && typeof value.instruction === 'string' && typeof value.mode === 'string' && value.mode in travelling
  && Array.isArray(value.point) && value.point.length === 2 && value.point.every(Number.isFinite);

const sameTurn = (one: Turn, other: Turn) => one.instruction === other.instruction && one.mode === other.mode
  && distance(one.point, other.point) < 5;

/** Turns saved to report later, newest first. */
export function savedTurns(): Turn[] {
  if (unsaved) return unsaved;
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? '[]') as unknown;
    return Array.isArray(stored) ? stored.filter(isTurn) : [];
  } catch { return []; }
}

function keep(turns: Turn[]) {
  try {
    if (turns.length) localStorage.setItem(storageKey, JSON.stringify(turns));
    else localStorage.removeItem(storageKey);
    unsaved = undefined;
  } catch { unsaved = turns; }
  for (const listener of listeners) listener();
}

/** Saves a turn for later. Saving the same one again changes nothing. */
export function saveTurn({ point, instruction, mode }: Turn) {
  const turns = savedTurns();
  const saved = { point, instruction, mode };
  if (!turns.some((turn) => sameTurn(turn, saved))) keep([saved, ...turns].slice(0, mostSaved));
}

export function deleteTurn(deleted: Turn) {
  keep(savedTurns().filter((turn) => !sameTurn(turn, deleted)));
}

export function deleteSavedTurns() {
  keep([]);
}

export function onSavedTurnsChange(listener: () => void) {
  listeners.add(listener);
}
