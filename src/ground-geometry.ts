/** Plane geometry in metres on the ground, for shapes the web map works out from the streets on screen. */
export type Position = [number, number];
/** A street's centre line and how wide the map draws it, in metres on the ground. */
export type Street = { line: Position[]; width: number; service?: boolean };
export type Segment = { a: Position; b: Position; street: number; at: number };

/** Lines that pass this close share a junction: tile geometry is rounded to about a third of a metre. */
export const touch = 0.8;

export const sub = (a: Position, b: Position): Position => [a[0] - b[0], a[1] - b[1]];
export const along = (from: Position, direction: Position, distance: number): Position =>
  [from[0] + direction[0] * distance, from[1] + direction[1] * distance];
export const length = ([x, y]: Position) => Math.hypot(x, y);

/** The nearest point of a segment to `p`, as a fraction along it. */
export function nearest(p: Position, { a, b }: Segment) {
  const d = sub(b, a);
  const square = d[0] * d[0] + d[1] * d[1];
  const t = square ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / square)) : 0;
  return { t, distance: length(sub(p, along(a, d, t))) };
}

/** Segments by the square they pass through, so each point only asks its neighbours. */
const cell = 50;

function squares(a: number, b: number, margin: number) {
  const first = Math.floor((Math.min(a, b) - margin) / cell);
  return Array.from({ length: Math.floor((Math.max(a, b) + margin) / cell) - first + 1 }, (_, i) => first + i);
}

export const push = <T>(map: Map<string, T[]>, key: string, value: T) => map.get(key)?.push(value) ?? map.set(key, [value]);

/** Finds the segments that pass within `margin` of a point, and some that don't. */
export function segmentGrid(segments: Segment[], margin = touch) {
  const grid = new Map<string, Segment[]>();
  for (const segment of segments) {
    const rows = squares(segment.a[1], segment.b[1], margin);
    squares(segment.a[0], segment.b[0], margin).forEach((x) => rows.forEach((y) => push(grid, `${x},${y}`, segment)));
  }
  return (point: Position) => grid.get(`${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`) ?? [];
}

export const segmentsOf = (streets: Street[]) => streets.flatMap(({ line }, street) =>
  line.slice(1).map((b, at): Segment => ({ a: line[at], b, street, at })));
