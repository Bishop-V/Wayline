import { along, length, nearest, segmentGrid, segmentsOf, sub, touch } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';

/**
 * Puts sidewalks against the curb. OpenStreetMap maps a sidewalk as a line where people walk, often a few metres from
 * the street as the map draws it, which would leave a strip of bare land between the two.
 */

/** A sidewalk this many metres or less from its curb is moved to it. Farther off, there is more likely a lawn between. */
const usual = 6;
/** One that has been moved stays at the curb through wider spots, as at a corner, so it doesn't swing out and back. */
const widest = 9;
/** Sidewalks are followed in steps of this many metres, so they keep to a bend in the street. */
const step = 5;

type Curb = { street: number; gap: number; beside: Position; away: Position };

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

/** Where a sidewalk of this half width sits against the nearest curb to a point, if one is close enough. */
function curbAt(point: Position, half: number, near: Segment[], streets: Street[]): Curb | undefined {
  let best: Curb | undefined;
  for (const segment of near) {
    const { t, distance } = nearest(point, segment);
    const reach = streets[segment.street].width / 2 + half;
    const gap = distance - reach;
    // Mapped well inside the street, it isn't this street's sidewalk.
    if (gap > widest || gap < -half * 2 || distance < touch || (best && Math.abs(gap) >= Math.abs(best.gap))) continue;
    const centre = along(segment.a, sub(segment.b, segment.a), t);
    const away = along([0, 0], sub(point, centre), 1 / distance);
    best = { street: segment.street, gap, away, beside: along(centre, away, reach) };
  }
  return best;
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

/** The curve from one street's curb round to the next one's, or nothing when the two run much the same way. */
function bend(first: Curb, second: Curb): Position[] {
  const a = first.away, b = second.away;
  const cross = a[0] * b[1] - a[1] * b[0];
  if (Math.abs(cross) < 0.5) return [];
  // Where the two sidewalks would meet if both ran straight on.
  const p = first.beside, q = second.beside;
  const da = a[0] * p[0] + a[1] * p[1], db = b[0] * q[0] + b[1] * q[1];
  const corner: Position = [(da * b[1] - db * a[1]) / cross, (a[0] * db - b[0] * da) / cross];
  if (length(sub(corner, p)) > 20 || length(sub(corner, q)) > 20) return [];
  // A little toward the junction, so the curve tucks under the street's rounded corner with no gap between.
  const tucked = along(corner, [a[0] + b[0], a[1] + b[1]], -0.8);
  return [0.25, 0.5, 0.75].map((t): Position => {
    const u = 1 - t;
    return [0, 1].map((i) => u * u * p[i] + 2 * u * t * tucked[i] + t * t * q[i]) as Position;
  });
}

/** Moves sidewalks to the curbs of the streets beside them, for lines and widths in metres. */
export function curbSidewalks(streets: Street[], width: number) {
  const half = width / 2;
  const near = segmentGrid(segmentsOf(streets), widest + half + Math.max(0, ...streets.map((street) => street.width / 2)));
  const curb = (point: Position) => curbAt(point, half, near(point), streets);
  return {
    line(sidewalk: Position[]): Position[] {
      const points = steps(sidewalk);
      const curbs = withoutLawns(points.map(curb));
      const moved = points.flatMap((point, i) => {
        const here = curbs[i], before = curbs[i - 1];
        const turn = here && before && here.street !== before.street ? bend(before, here) : [];
        return [...turn, here?.beside ?? point];
      });
      return moved.filter((point, i) => !i || length(sub(point, moved[i - 1])) > 0.05);
    },
    /** The piece that joins a footpath's end, where it met the mapped sidewalk, to the moved one. */
    link(end: Position): Position[] | undefined {
      const here = curb(end);
      return here && here.gap > touch ? [end, here.beside] : undefined;
    },
  };
}
