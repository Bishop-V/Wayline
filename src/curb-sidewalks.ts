import { along, length, nearest, segmentGrid, segmentsOf, sub, touch } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';
import type { Corner } from './street-corners';

/**
 * Puts sidewalks against the curb. OpenStreetMap maps a sidewalk as a line where people walk, often a few metres from
 * the street as the map draws it, which would leave a strip of bare land between the two.
 */

/** A sidewalk this many metres or less from its curb is moved to it. Farther off, there is more likely a lawn between. */
const usual = 6;
/** One that has been moved stays at the curb through wider spots, as at a corner, so it doesn't swing out and back. */
const widest = 12;
/** Sidewalks are followed in steps of this many metres, then more closely wherever the curb turns. */
const step = 4;
/** How far, in metres, a sidewalk may stray from the curb between two of its points. */
const stray = 0.08;

/** How far a sidewalk is from its place at the curb, and that place. */
type Curb = { gap: number; beside: Position };

/** The points along a line, no more than a step apart. */
function steps(line: Position[]): Position[] {
  return line.flatMap((from, i) => {
    const to = line[i + 1];
    if (!to) return [from];
    const span = sub(to, from);
    const count = Math.max(1, Math.ceil(length(span) / step));
    return Array.from({ length: count }, (_, k) => along(from, span, k / count));
  });
}

/** Where a sidewalk of this half width sits against a street's straight curb. */
function besideStreet(point: Position, half: number, segment: Segment, street: Street): Curb | undefined {
  const { t, distance } = nearest(point, segment);
  if (distance < touch) return;
  const reach = street.width / 2 + half;
  const centre = along(segment.a, sub(segment.b, segment.a), t);
  return { gap: distance - reach, beside: along(centre, sub(point, centre), reach / distance) };
}

/** Where it sits inside the curb of a rounded corner, for a point the corner's arc faces. */
function besideCorner(point: Position, half: number, { centre, radius, from, sweep }: Corner): Curb | undefined {
  const out = sub(point, centre), distance = length(out);
  const reach = radius - half;
  if (reach <= 0 || distance < 0.01) return;
  const full = Math.PI * 2;
  const turn = ((Math.atan2(out[1], out[0]) - from) * Math.sign(sweep) % full + full) % full;
  // Past either straight curb it is in the street, which places it itself.
  if (turn > Math.abs(sweep) || distance * Math.max(Math.cos(turn), Math.cos(Math.abs(sweep) - turn)) > radius) return;
  return { gap: reach - distance, beside: along(centre, out, reach / distance) };
}

/** Of the places a sidewalk could take, the one at the curb nearest to it. A point well inside a street has none. */
function nearestCurb(curbs: (Curb | undefined)[], half: number): Curb | undefined {
  let best: Curb | undefined;
  for (const curb of curbs) if (curb && (!best || curb.gap < best.gap)) best = curb;
  return best && best.gap <= widest && best.gap >= -half * 2 ? best : undefined;
}

/** Leaves out each run of curbs that is never close enough to begin with. */
function withoutLawns(curbs: (Curb | undefined)[]) {
  const starts = (curb?: Curb) => curb !== undefined && curb.gap <= usual;
  return curbs.map((curb, i) => {
    if (!curb || starts(curb)) return curb;
    const end = curbs.indexOf(undefined, i), before = curbs.lastIndexOf(undefined, i);
    return curbs.slice(before + 1, end < 0 ? undefined : end).some(starts) ? curb : undefined;
  });
}

/** Moves sidewalks to the curbs of the streets and rounded corners beside them, for lines and widths in metres. */
export function curbSidewalks(streets: Street[], corners: Corner[], width: number) {
  const half = width / 2;
  const near = segmentGrid(segmentsOf(streets), widest + half + Math.max(0, ...streets.map((street) => street.width / 2)));
  const curb = (point: Position) => nearestCurb([
    ...near(point).map((segment) => besideStreet(point, half, segment, streets[segment.street])),
    ...corners.filter(({ centre, radius }) => length(sub(point, centre)) < radius + widest).map((corner) => besideCorner(point, half, corner)),
  ], half);
  /** The points between two at the curb that keep the line against it, so no land shows between it and the street. */
  const between = (from: Position, to: Position, depth = 6): Position[] => {
    const span = sub(to, from);
    if (!depth || length(span) < 0.4) return [];
    const middle = along(from, span, 0.5);
    const place = curb(middle)?.beside;
    if (!place || length(sub(place, middle)) < stray) return [];
    // A place farther off than the two points are apart belongs to another curb.
    if (length(sub(place, middle)) > length(span)) return [];
    return [...between(from, place, depth - 1), place, ...between(place, to, depth - 1)];
  };
  return {
    line(sidewalk: Position[]): Position[] {
      const points = steps(sidewalk);
      const curbs = withoutLawns(points.map(curb));
      const moved = points.flatMap((point, i) => {
        const here = curbs[i]?.beside, before = curbs[i - 1]?.beside;
        return [...(here && before ? between(before, here) : []), here ?? point];
      });
      return moved.filter((point, i) => !i || length(sub(point, moved[i - 1])) > 0.05);
    },
    /**
     * The piece that carries a footpath on to the moved sidewalk, from `inside`, its next point back, through `end`,
     * where it met the mapped one. It runs straight on where that leads to the sidewalk, and otherwise turns to it.
     */
    link(inside: Position, end: Position): Position[] | undefined {
      const here = curb(end);
      if (!here || here.gap <= touch) return;
      const back = sub(inside, end), size = length(back);
      const start = size ? along(end, back, Math.min(1, width / size)) : end;
      for (let walked = 0.25; size && walked <= here.gap * 2; walked += 0.25) {
        const ahead = along(end, back, -walked / size);
        const gap = curb(ahead)?.gap;
        if (gap === undefined) break;
        if (gap <= 0) return [start, ahead];
      }
      return [start, end, here.beside];
    },
  };
}
