/**
 * Rounds the corners where streets meet close in. The basemap carries each street as a centre line, so two wide lines
 * cross in square corners; a small fillet in the street's colour fills each one, worked out from the lines on screen.
 */
import { along, length, nearest, push, segmentGrid, segmentsOf, sub, touch } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';

/** A rounded corner: the shape that fills it, and the curb's arc, `sweep` radians on from the angle `from`. */
export type Corner = {
  ring: Position[];
  centre: Position;
  radius: number;
  from: number;
  sweep: number;
  start: Position;
  end: Position;
  armA: Position;
  armB: Position;
  service?: boolean;
};
type Arm = { angle: number; direction: Position; half: number; length: number; service?: boolean };

/** The curb's radius on the ground. */
const radius = 5;
/** Smaller curb return where a service alley or driveway meets a street. */
const serviceRadius = 2.2;
/** Minimum clamped radius for slightly short arms. */
const minRadius = 1.8;
/** Arms shorter than this are left square. */
const minArmLength = 7;
/** An arm's direction is taken this far from the junction, so a kink right at it doesn't turn the corner. */
const sample = 6;
/** Corners sharper or flatter than these angles are left as they are. */
const sharpest = 55 * Math.PI / 180;
const flattest = 150 * Math.PI / 180;
/** Maximum tangent reach along each arm so acute angles never project a spike. */
const maxFilletReach = 8;

/** Where two segments cross, if they do. */
function crossing(first: Segment, second: Segment): Position | undefined {
  const d = sub(first.b, first.a), e = sub(second.b, second.a), f = sub(second.a, first.a);
  const cross = d[0] * e[1] - d[1] * e[0];
  if (!cross) return;
  const t = (f[0] * e[1] - f[1] * e[0]) / cross, u = (f[0] * d[1] - f[1] * d[0]) / cross;
  return t > 0 && t < 1 && u > 0 && u < 1 ? along(first.a, d, t) : undefined;
}

/** The arm that leaves `from` along a street: toward its vertex `next`, then on in steps of `step`. */
function armAlong(from: Position, street: Street, next: number, step: 1 | -1): Arm | undefined {
  const line = street.line;
  const closed = line.length > 3 && length(sub(line[0], line[line.length - 1])) <= touch;
  const count = closed ? line.length - 1 : line.length;
  let walked = 0, last = from, towards: Position | undefined;
  if (closed) {
    let idx = ((next % count) + count) % count;
    for (let steps = 0; steps < count; steps++) {
      const point = line[idx];
      const span = length(sub(point, last));
      if (!towards && walked + span >= sample) towards = along(last, sub(point, last), (sample - walked) / span);
      walked += span;
      last = point;
      if (towards && walked >= 40) break;
      idx = (idx + step + count) % count;
    }
  } else {
    for (let i = next; i >= 0 && i < line.length; i += step) {
      const span = length(sub(line[i], last));
      if (!towards && walked + span >= sample) towards = along(last, sub(line[i], last), (sample - walked) / span);
      walked += span;
      last = line[i];
    }
  }
  if (walked < 1) return;
  const vector = sub(towards ?? last, from);
  const size = length(vector);
  if (!size) return;
  const direction: Position = [vector[0] / size, vector[1] / size];
  return { angle: Math.atan2(direction[1], direction[0]), direction, half: street.width / 2, length: walked, service: street.service };
}

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const sameWay = Math.cos(12 * Math.PI / 180);

/** Adds an arm, keeping one for each direction: two tiles hold the same street where they meet. */
function addArm(arms: Arm[], arm: Arm) {
  const same = arms.findIndex((other) => dot(other.direction, arm.direction) > sameWay);
  if (same < 0) arms.push(arm);
  else if (arm.length > arms[same].length) {
    arms[same] = { ...arm, half: Math.max(arm.half, arms[same].half), service: arm.service && arms[same].service };
  }
}

/** The ways a segment leads away from a point on it, toward each of its ends. */
function armsAlong(point: Position, segment: Segment, street: Street) {
  return ([[segment.a, segment.at, -1], [segment.b, segment.at + 1, 1]] as const)
    // A segment that ends at the junction leads away from it only through its other end.
    .filter(([end]) => length(sub(end, point)) > touch)
    .flatMap(([, next, step]) => armAlong(point, street, next, step) ?? []);
}

/** Every way out of a junction along the streets whose segments pass through it, one per direction. */
function armsAt(point: Position, segments: Segment[], streets: Street[]) {
  const arms: Arm[] = [];
  segments.filter((segment) => nearest(point, segment).distance <= touch)
    .flatMap((segment) => armsAlong(point, segment, streets[segment.street]))
    .forEach((arm) => addArm(arms, arm));
  return arms.sort((a, b) => a.angle - b.angle);
}

/** The rounded corner between an arm and the next one counterclockwise. */
function fillet(point: Position, first: Arm, second: Arm): Corner | undefined {
  if (first.service && second.service) return;
  if (first.length < minArmLength || second.length < minArmLength) return;
  const turn = (second.angle - first.angle + Math.PI * 2) % (Math.PI * 2);
  if (turn < sharpest || turn > flattest) return;
  const service = Boolean(first.service || second.service);
  const cornerRadius = service ? serviceRadius : radius;
  const a = first.direction, b = second.direction;
  // Each curb facing the corner: left of the first arm, right of the second.
  const fromA = along(point, [-a[1], a[0]], first.half), fromB = along(point, [b[1], -b[0]], second.half);
  const cross = a[0] * b[1] - a[1] * b[0];
  const gap = sub(fromB, fromA);
  const onA = (gap[0] * b[1] - gap[1] * b[0]) / cross;
  const corner = along(fromA, a, onA);
  const onB = (corner[0] - fromB[0]) * b[0] + (corner[1] - fromB[1]) * b[1];
  const maxReach = Math.min(first.length - onA, second.length - onB, maxFilletReach);
  if (maxReach <= 0) return;
  const effectiveRadius = Math.min(cornerRadius, maxReach * Math.tan(turn / 2));
  if (effectiveRadius < minRadius) return;
  const reach = effectiveRadius / Math.tan(turn / 2);
  const middle: Position = [a[0] + b[0], a[1] + b[1]];
  const bisector: Position = [middle[0] / length(middle), middle[1] / length(middle)];
  const centre = along(corner, bisector, effectiveRadius / Math.sin(turn / 2));
  const start = along(corner, a, reach), end = along(corner, b, reach);
  const from = Math.atan2(start[1] - centre[1], start[0] - centre[0]);
  let sweep = Math.atan2(end[1] - centre[1], end[0] - centre[0]) - from;
  if (sweep > Math.PI) sweep -= Math.PI * 2;
  if (sweep < -Math.PI) sweep += Math.PI * 2;
  const arc = Array.from({ length: 11 }, (_, i): Position => {
    const angle = from + sweep * i / 10;
    return [centre[0] + effectiveRadius * Math.cos(angle), centre[1] + effectiveRadius * Math.sin(angle)];
  });
  // Tucked a little into both streets, so no hairline of what lies under shows along the joins.
  const tuck = (p: Position) => along(p, bisector, -0.35);
  return {
    ring: [tuck(corner), tuck(start), ...arc, tuck(end), tuck(corner)],
    centre,
    radius: effectiveRadius,
    from,
    sweep,
    start,
    end,
    armA: a,
    armB: b,
    ...(service ? { service: true } : {}),
  };
}

/** Points that may be junctions: street ends, vertices and places where two lines cross. */
function candidates(streets: Street[], segments: Segment[]) {
  const points = streets.flatMap(({ line }) => line);
  const byWest = [...segments].sort((x, y) => Math.min(x.a[0], x.b[0]) - Math.min(y.a[0], y.b[0]));
  byWest.forEach((first, i) => {
    const east = Math.max(first.a[0], first.b[0]);
    for (let j = i + 1; j < byWest.length && Math.min(byWest[j].a[0], byWest[j].b[0]) <= east; j++) {
      if (byWest[j].street === first.street) continue;
      const point = crossing(first, byWest[j]);
      if (point) points.push(point);
    }
  });
  return points;
}

const around = [-1, 0, 1].flatMap((x) => [-1, 0, 1].map((y) => [x, y]));

/** Junctions already done, so one met from several streets is filled once. */
function pointSet() {
  const seen = new Map<string, Position[]>();
  const square = (point: Position): Position => [Math.floor(point[0] / 4), Math.floor(point[1] / 4)];
  return {
    has(point: Position) {
      const [x, y] = square(point);
      return around.some(([dx, dy]) => seen.get(`${x + dx},${y + dy}`)?.some((other) => length(sub(other, point)) <= touch * 2));
    },
    add: (point: Position) => push(seen, square(point).join(','), point),
  };
}

/** The fillets between each arm of a junction and the next. A bend or a straight join has none. */
function junctionFillets(arms: Arm[], point: Position) {
  if (arms.length < 3) return [];
  return arms.flatMap((arm, i) => {
    return fillet(point, arm, arms[(i + 1) % arms.length]) ?? [];
  });
}

/** Small disc filling the butt-cap notch where two or more road segments meet at an angle. */
function jointDisc(point: Position, radius: number): Position[] {
  const steps = 12;
  const ring = Array.from({ length: steps }, (_, i): Position => {
    const a = (i / steps) * Math.PI * 2;
    return [point[0] + radius * Math.cos(a), point[1] + radius * Math.sin(a)];
  });
  ring.push(ring[0]);
  return ring;
}

/** True when a 2-arm vertex is a split-way seam (an arm starts/ends there) with a visible bend. */
function needsJointCap(point: Position, arms: Arm[], nearSegments: Segment[]): number | undefined {
  if (arms.length < 2) return;
  const nonService = arms.filter((a) => !a.service);
  if (nonService.length < 2) return;
  if (arms.length >= 3) return Math.min(...nonService.map((a) => a.half));
  // For 2 arms, only cap when a way actually terminates at `point` (butt-cap seam) and bends noticeably.
  const turn = Math.abs((nonService[1].angle - nonService[0].angle + Math.PI * 2) % (Math.PI * 2) - Math.PI);
  if (turn < 8 * Math.PI / 180) return;
  const hasEndpoint = nearSegments.some((seg) =>
    length(sub(seg.a, point)) <= touch || length(sub(seg.b, point)) <= touch);
  return hasEndpoint ? Math.min(nonService[0].half, nonService[1].half) : undefined;
}

/** Single-pass computation of rounded corners, 3+ arm junctions, and butt-cap joint fills. */
export function streetCornersAndJunctions(streets: Street[]): {
  corners: Corner[];
  junctions: Position[];
  jointCaps: Position[][];
} {
  const segments = segmentsOf(streets);
  const near = segmentGrid(segments);
  const done = pointSet();
  const corners: Corner[] = [];
  const junctions: Position[] = [];
  const jointCaps: Position[][] = [];
  const insideRoadbed = (corner: Corner) => {
    const midAngle = corner.from + corner.sweep / 2;
    const arcMid: Position = [
      corner.centre[0] + corner.radius * Math.cos(midAngle),
      corner.centre[1] + corner.radius * Math.sin(midAngle),
    ];
    return near(arcMid).some((seg) => nearest(arcMid, seg).distance < streets[seg.street].width / 2 - 0.4);
  };
  const tipOffCurb = (pt: Position) =>
    !near(pt).some((seg) => Math.abs(nearest(pt, seg).distance - streets[seg.street].width / 2) <= 1.2);
  for (const point of candidates(streets, segments)) {
    if (done.has(point)) continue;
    const nearSegs = near(point);
    const arms = armsAt(point, nearSegs, streets);
    if (arms.length < 2) continue;
    const capRadius = needsJointCap(point, arms, nearSegs);
    if (arms.length >= 3 || capRadius !== undefined) done.add(point);
    if (arms.length >= 3) junctions.push(point);
    if (capRadius !== undefined && capRadius >= 1.5) jointCaps.push(jointDisc(point, capRadius));
    if (arms.length >= 3) {
      for (const corner of junctionFillets(arms, point)) {
        if (!insideRoadbed(corner) && !tipOffCurb(corner.start) && !tipOffCurb(corner.end)) corners.push(corner);
      }
    }
  }
  return { corners, junctions, jointCaps };
}

/** The rounded corners of every junction, for streets given in metres. */
export function streetCorners(streets: Street[]): Corner[] {
  return streetCornersAndJunctions(streets).corners;
}

/** Every junction where three or more street arms meet, deduplicated, in metres. */
export function streetJunctions(streets: Street[]): Position[] {
  return streetCornersAndJunctions(streets).junctions;
}

const unitDir = (v: Position): Position | undefined => {
  const s = length(v);
  return s > 1e-9 ? [v[0] / s, v[1] / s] : undefined;
};

function polyLength(line: Position[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += length(sub(line[i], line[i - 1]));
  return total;
}

/** Builds a closed polygon of constant `width` around a polyline, extending slightly past both ends to seal seams. */
function strokePolygon(line: Position[], width: number): Position[] {
  const half = width / 2;
  const pts = line.filter((p, i) => !i || length(sub(p, line[i - 1])) > 0.05);
  if (pts.length < 2) return [];
  const dStart = unitDir(sub(pts[1], pts[0]));
  const dEnd = unitDir(sub(pts[pts.length - 1], pts[pts.length - 2]));
  if (!dStart || !dEnd) return [];
  const ext = [along(pts[0], dStart, -0.35), ...pts.slice(1, -1), along(pts[pts.length - 1], dEnd, 0.35)];
  const left: Position[] = [];
  const right: Position[] = [];
  for (let i = 0; i < ext.length; i++) {
    const prev = i > 0 ? unitDir(sub(ext[i], ext[i - 1])) : undefined;
    const next = i < ext.length - 1 ? unitDir(sub(ext[i + 1], ext[i])) : undefined;
    const dir = prev && next ? (unitDir([prev[0] + next[0], prev[1] + next[1]]) ?? next) : (next ?? prev);
    if (!dir) continue;
    const normal: Position = [-dir[1], dir[0]];
    const cosHalf = prev && next ? Math.max(0.5, dot(prev, dir)) : 1;
    const offset = Math.min(half / cosHalf, half * 1.6);
    left.push(along(ext[i], normal, offset));
    right.push(along(ext[i], normal, -offset));
  }
  if (left.length < 2) return [];
  return [...left, ...right.reverse(), left[0]];
}

/** Walks `taperLen` metres along `line` from either the start (`atEnd=false`) or end (`atEnd=true`). */
function sampleFromEnd(line: Position[], atEnd: boolean, dist: number): { point: Position; dir: Position } | undefined {
  const pts = atEnd ? [...line].reverse() : line;
  let walked = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = sub(pts[i], pts[i - 1]);
    const len = length(seg);
    if (len < 1e-6) continue;
    const dir: Position = [seg[0] / len, seg[1] / len];
    if (walked + len >= dist || i === pts.length - 1) {
      const rem = Math.min(len, Math.max(0, dist - walked));
      return { point: along(pts[i - 1], dir, rem), dir };
    }
    walked += len;
  }
  return undefined;
}

/** Builds a smooth tapered quadrilateral from `wideWidth` down to `narrowWidth` along `narrow`. */
function taperPolygon(line: Position[], atEnd: boolean, wideWidth: number, narrowWidth: number, taperLen: number): Position[] {
  const start = sampleFromEnd(line, atEnd, 0);
  const end = sampleFromEnd(line, atEnd, taperLen);
  if (!start || !end) return [];
  const p0 = along(start.point, start.dir, -0.35);
  const n0: Position = [-start.dir[1], start.dir[0]];
  const n1: Position = [-end.dir[1], end.dir[0]];
  const hw = wideWidth / 2;
  const hn = narrowWidth / 2;
  const ring: Position[] = [
    along(p0, n0, hw),
    along(end.point, n1, hn),
    along(end.point, n1, -hn),
    along(p0, n0, -hw),
  ];
  ring.push(ring[0]);
  return ring;
}

/**
 * Normalizes short collinear OSM class-change stubs (e.g. a short `unclassified` segment sitting between two `tertiary`
 * segments across an intersection) and emits smooth taper polygons where a wider street meets a narrower street
 * collinearly, eliminating sudden step notches and white corner beaks.
 */
export function normalizeStreetWidths(input: Street[]): { streets: Street[]; widthPatches: Position[][] } {
  const streets = input.map((s) => ({ ...s }));
  const widthPatches: Position[][] = [];
  const nonServiceIdx = streets.flatMap((s, i) => (!s.service && s.line.length >= 2 ? [i] : []));
  if (nonServiceIdx.length < 2) return { streets, widthPatches };

  const segs = segmentsOf(streets);
  const near = segmentGrid(segs, 4);

  const infoAtEnd = (idx: number, atEnd: boolean) => {
    const line = streets[idx].line;
    const pt = atEnd ? line[line.length - 1] : line[0];
    const inward = atEnd ? unitDir(sub(line[line.length - 2], line[line.length - 1])) : unitDir(sub(line[1], line[0]));
    if (!pt || !inward) return { touchesOther: false, widerCollinear: 0 };
    let touchesOther = false;
    let widerCollinear = 0;
    for (const seg of near(pt)) {
      if (seg.street === idx || streets[seg.street].service) continue;
      const other = streets[seg.street];
      if (nearest(pt, seg).distance > 0.5) continue;
      touchesOther = true;
      if (other.width <= streets[idx].width + 0.5) continue;
      const otherPts = other.line;
      const dStart = length(sub(pt, otherPts[0]));
      const dEnd = length(sub(pt, otherPts[otherPts.length - 1]));
      let outDir: Position | undefined;
      if (dStart <= 0.5) outDir = unitDir(sub(otherPts[1], otherPts[0]));
      else if (dEnd <= 0.5) outDir = unitDir(sub(otherPts[otherPts.length - 2], otherPts[otherPts.length - 1]));
      else outDir = unitDir(sub(seg.b, seg.a));
      if (!outDir) continue;
      const alignment = dStart <= 0.5 || dEnd <= 0.5 ? dot(outDir, inward) : -Math.abs(dot(outDir, inward));
      if (alignment < -0.9 && other.width > widerCollinear) widerCollinear = other.width;
    }
    return { touchesOther, widerCollinear };
  };

  // Pass 1: promote short collinear narrow stubs.
  for (const idx of nonServiceIdx) {
    const len = polyLength(streets[idx].line);
    if (len > 30 || len < 0.5) continue;
    const a = infoAtEnd(idx, false);
    const b = infoAtEnd(idx, true);
    const bothWider = a.widerCollinear > 0 && b.widerCollinear > 0;
    const oneWiderAtJunction = len <= 25 && ((a.widerCollinear > 0 && b.touchesOther) || (b.widerCollinear > 0 && a.touchesOther));
    if (!bothWider && !oneWiderAtJunction) continue;
    const newWidth = Math.max(a.widerCollinear, b.widerCollinear);
    if (newWidth <= streets[idx].width + 0.5) continue;
    streets[idx] = { ...streets[idx], width: newWidth };
    const patch = strokePolygon(streets[idx].line, newWidth);
    if (patch.length >= 4) widthPatches.push(patch);
  }

  // Pass 2: smooth collinear width transitions where a wider street meets a narrower street.
  for (const idx of nonServiceIdx) {
    const len = polyLength(streets[idx].line);
    if (len < 4) continue;
    for (const atEnd of [false, true]) {
      const info = infoAtEnd(idx, atEnd);
      if (info.widerCollinear <= streets[idx].width + 1.0) continue;
      const patch = taperPolygon(streets[idx].line, atEnd, info.widerCollinear, streets[idx].width, Math.min(6, len * 0.6));
      if (patch.length >= 4) widthPatches.push(patch);
    }
  }

  return { streets, widthPatches };
}
