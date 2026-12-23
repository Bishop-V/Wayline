// Where the travel-time labels of a route's choices go on the map. Departures that follow the same line share one
// label, and labels move along their own line rather than cover each other.
type Point = [number, number];
type Line = readonly (readonly number[])[];
export type LabelSpot = { index: number; points: Point[] };
type Size = { width: number; height: number };

/** Part of a route that has to be its own before the route gets its own label. */
const ownShare = 0.1;
/** How far along its line a label may sit, best first. */
const fractions = [0.4, 0.5, 0.3, 0.6, 0.2, 0.7, 0.1, 0.8, 0.9];
/** Clear space kept between two labels, in pixels. */
const gap = 4;

// About 10 metres, so two drawings of the same track still count as one.
const cell = (point: readonly number[]) => `${point[0].toFixed(4)},${point[1].toFixed(4)}`;
const span = (a: readonly number[], b: readonly number[]) =>
  Math.hypot((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]);

type Piece = { from: readonly number[]; to: readonly number[]; length: number };
function pieces(lines: readonly Line[], shared?: ReadonlySet<string>): Piece[] {
  return lines.flatMap((line) => line.slice(1).flatMap((to, position) => {
    const from = line[position];
    if (shared?.has(cell(from)) && shared.has(cell(to))) return [];
    return [{ from, to, length: span(from, to) }];
  }));
}
const total = (parts: Piece[]) => parts.reduce((sum, { length }) => sum + length, 0);

function along(parts: Piece[], fraction: number): Point {
  let left = total(parts) * fraction;
  for (const { from, to, length } of parts) {
    if (left <= length && length) {
      const share = left / length;
      return [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
    }
    left -= length;
  }
  const { to } = parts[parts.length - 1];
  return [to[0], to[1]];
}

/**
 * The routes that get a label, the chosen one first, each with the places its label may sit, best first: on the
 * part no other labelled route shares, then anywhere along it. `routes` holds each route's lines.
 */
export function labelSpots(routes: readonly (readonly Line[])[], active = 0): LabelSpot[] {
  const order = routes.map((_, index) => index).sort((a, b) => Number(b === active) - Number(a === active) || a - b);
  const cells = routes.map((lines) => new Set(lines.flatMap((line) => line.map(cell))));
  const kept: number[] = [];
  for (const index of order) {
    const whole = total(pieces(routes[index]));
    if (!whole) continue;
    const seen = kept.some((other) => total(pieces(routes[index], cells[other])) < whole * ownShare);
    if (!seen) kept.push(index);
  }
  return kept.map((index) => {
    const shared = new Set(kept.flatMap((other) => other === index ? [] : [...cells[other]]));
    const whole = pieces(routes[index]);
    const own = pieces(routes[index], shared);
    return {
      index,
      points: (own.length ? [own, whole] : [whole]).flatMap((parts) => fractions.map((fraction) => along(parts, fraction))),
    };
  });
}

/**
 * Picks a place for each label so that none cover each other on the screen, in the order given. A label with no
 * free place left gets none until the map moves.
 */
export function placeLabels(
  labels: readonly { points: readonly Point[]; size: Size }[], project: (point: Point) => { x: number; y: number },
): (Point | undefined)[] {
  const taken: { x: number; y: number; size: Size }[] = [];
  return labels.map(({ points, size }) => points.find((point) => {
    const { x, y } = project(point);
    const free = taken.every((other) => Math.abs(other.x - x) >= (other.size.width + size.width) / 2 + gap
      || Math.abs(other.y - y) >= (other.size.height + size.height) / 2 + gap);
    if (free) taken.push({ x, y, size });
    return free;
  }));
}
