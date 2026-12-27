import { along, length, nearest, segmentGrid, segmentsOf, sub, touch } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';
import { addBendCollars, dedupeAndStitch } from './line-stitch';
import type { Corner } from './street-corners';

/**
 * Puts sidewalks against the curb. OpenStreetMap maps a sidewalk as a line where people walk, often a few metres from
 * the street as the map draws it, which would leave a strip of bare land between the two.
 */

/** Sidewalks tuck slightly under the street and corner fillets so bends never reveal a hairline gap. */
export const curbOverlap = 0.35;
/** A sidewalk this many metres or less from its curb is moved to it. Farther off, there is more likely a lawn between. */
const usual = 6;
/** One that has been moved stays at the curb through wider spots, as at a corner, so it doesn't swing out and back. */
const widest = 12;
/** Sidewalks are followed in steps of this many metres, then more closely wherever the curb turns. */
const step = 2.5;
/** How far, in metres, a sidewalk may stray from the curb between two of its points. */
const stray = 0.08;
/** Maximum length of a perpendicular curb-ramp stub to discard. */
const maxStubLength = 9;
/** A sidewalk that meets a street more steeply than this (50°) is on its way over it, not beside it. */
const overStreet = Math.cos(50 * Math.PI / 180);
/** Sidewalks are checked for a street in their way in steps of this many metres. */
const crossingStep = 0.5;
/** A piece of sidewalk shorter than this between two streets is left out. */
const minPiece = 1.5;
/** Max distance from a corner's sidewalk tangent point to bridge two separate sidewalk ways. */
const bridgeReach = 10;

/** How far a sidewalk is from its place at the curb, and that place. */
type Curb = { gap: number; beside: Position };
export type CurbSidewalk = { line: Position[]; surface?: string };

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const unit = (v: Position): Position | undefined => {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
};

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

function lineLength(line: Position[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += length(sub(line[i], line[i - 1]));
  return total;
}

/** Where a sidewalk of this half width sits against a street's straight curb (tucked under by `curbOverlap`). */
function besideStreet(point: Position, half: number, segment: Segment, street: Street): Curb | undefined {
  const { t, distance } = nearest(point, segment);
  if (distance < touch) return;
  const reach = Math.max(0.1, street.width / 2 + half - curbOverlap);
  const centre = along(segment.a, sub(segment.b, segment.a), t);
  return { gap: distance - (street.width / 2 + half), beside: along(centre, sub(point, centre), reach / distance) };
}

/** Where it sits inside the curb of a rounded corner, for a point the corner's arc faces. */
function besideCorner(point: Position, half: number, { centre, radius, from, sweep }: Corner): Curb | undefined {
  const out = sub(point, centre), distance = length(out);
  const reach = radius - half + curbOverlap;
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

/** The sidewalk centreline radius and tangent points concentric with a rounded corner, with short straight collars. */
function cornerSidewalk(corner: Corner, half: number) {
  const swRadius = corner.radius - half + curbOverlap;
  if (swRadius <= 0.1) return;
  const start = along(corner.centre, sub(corner.start, corner.centre), swRadius / corner.radius);
  const end = along(corner.centre, sub(corner.end, corner.centre), swRadius / corner.radius);
  const collarStart = along(start, corner.armA, 0.5);
  const collarEnd = along(end, corner.armB, 0.5);
  const arc = (reverse = false): Position[] => {
    const curve = Array.from({ length: 9 }, (_, i): Position => {
      const t = reverse ? 1 - i / 8 : i / 8;
      const angle = corner.from + corner.sweep * t;
      return [corner.centre[0] + swRadius * Math.cos(angle), corner.centre[1] + swRadius * Math.sin(angle)];
    });
    return reverse ? [collarEnd, ...curve, collarStart] : [collarStart, ...curve, collarEnd];
  };
  return { start, end, radius: swRadius, arc };
}

/**
 * True if a point lies on the curb side of arm `arm` near `tangent` (within `maxAlong` going away from the junction
 * and `maxAcross` perpendicular to the arm).
 */
function alongArm(point: Position, tangent: Position, arm: Position, maxAlong = 10, maxAcross = 6): number | undefined {
  const delta = sub(point, tangent);
  const s = dot(delta, arm);
  const across = Math.abs(delta[0] * -arm[1] + delta[1] * arm[0]);
  if (s >= -maxAlong * 0.6 && s <= maxAlong && across <= maxAcross) return s;
  return undefined;
}

/** Moves sidewalks to the curbs of the streets and rounded corners beside them, for lines and widths in metres. */
export function curbSidewalks(allStreets: Street[], allCorners: Corner[], width: number) {
  // Sidewalks follow streets, not service alleys or driveways.
  const streets = allStreets.filter((street) => !street.service);
  const corners = allCorners.filter((corner) => !corner.service);
  const half = width / 2;
  const maxStreetHalf = Math.max(0, ...streets.map((street) => street.width / 2));
  const streetSegments = segmentsOf(streets);
  const near = segmentGrid(streetSegments, widest + half + maxStreetHalf);
  const stubGrid = segmentGrid(streetSegments, maxStreetHalf + half + 2);
  const swCorners = corners.flatMap((corner) => {
    const sw = cornerSidewalk(corner, half);
    return sw ? [{ corner, sw }] : [];
  });

  const insideRoad = (point: Position, margin: number): boolean =>
    stubGrid(point).some((seg) => nearest(point, seg).distance < streets[seg.street].width / 2 + margin);

  const isCurbStub = (line: Position[]): boolean => {
    if (line.length < 2) return true;
    const total = lineLength(line);
    if (total > maxStubLength) return false;
    const dir = unit(sub(line[line.length - 1], line[0]));
    if (!dir) return true;
    for (const end of [line[0], line[line.length - 1]]) {
      for (const seg of stubGrid(end)) {
        const street = streets[seg.street];
        const segDir = unit(sub(seg.b, seg.a));
        if (!segDir) continue;
        if (nearest(end, seg).distance < street.width / 2 + 0.5 && Math.abs(dot(dir, segDir)) < 0.65) {
          return true;
        }
      }
    }
    return false;
  };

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
    if (length(sub(place, middle)) > length(span)) return [];
    return [...between(from, place, depth - 1), place, ...between(place, to, depth - 1)];
  };

  /**
   * Replaces corner-crossing transitions within a snapped line with smooth concentric corner arcs.
   * Each corner is checked at most once, replacing the whole slice spanning armA..armB only when
   * the existing points deviate from the arc (e.g. a wide downtown corner or sharp jump).
   */
  const wrapWithinLine = (moved: Position[]): Position[] => {
    if (moved.length < 2 || !swCorners.length) return moved;
    let current = moved;
    for (const { corner, sw } of swCorners) {
      if (current.length < 2) break;
      // Locate the first and last points near each arm's tangent.
      const onA: number[] = [];
      const onB: number[] = [];
      for (let i = 0; i < current.length; i++) {
        const p = current[i];
        if (length(sub(p, corner.centre)) > corner.radius + widest) continue;
        if (alongArm(p, sw.start, corner.armA, bridgeReach, 5) !== undefined) onA.push(i);
        if (alongArm(p, sw.end, corner.armB, bridgeReach, 5) !== undefined) onB.push(i);
      }
      if (!onA.length || !onB.length) continue;

      // Pick the pair that flanks the corner transition cleanly (from outside tangent toward the corner).
      // Points at the corner itself can be near both arms, so the arms' middles say which comes first.
      const aBeforeB = onA[0] + onA[onA.length - 1] < onB[0] + onB[onB.length - 1];
      const reverse = !aBeforeB;
      const startCandidates = reverse ? onB : onA;
      const endCandidates = reverse ? onA : onB;
      const startTan = reverse ? sw.end : sw.start;
      const startArm = reverse ? corner.armB : corner.armA;
      const endTan = reverse ? sw.start : sw.end;
      const endArm = reverse ? corner.armA : corner.armB;

      // Entry index: last point on entry arm still outside its 0.5 m straight collar.
      let entryIdx = -1;
      for (const idx of startCandidates) {
        const s = dot(sub(current[idx], startTan), startArm);
        if (s >= 0.5) entryIdx = idx;
      }
      // Exit index: first point after entry on exit arm outside its 0.5 m straight collar.
      let exitIdx = -1;
      if (entryIdx >= 0) {
        for (const idx of endCandidates) {
          if (idx <= entryIdx) continue;
          const s = dot(sub(current[idx], endTan), endArm);
          if (s >= 0.5) { exitIdx = idx; break; }
        }
      }
      if (entryIdx < 0 || exitIdx < 0 || exitIdx <= entryIdx) continue;

      const arcPts = sw.arc(reverse);
      const before = current.slice(0, entryIdx + 1);
      const after = current.slice(exitIdx);
      if (length(sub(before[before.length - 1], arcPts[0])) < 0.35) before.pop();
      if (length(sub(after[0], arcPts[arcPts.length - 1])) < 0.35) after.shift();
      current = [...before, ...arcPts, ...after];
    }
    return current.filter((point, i) => !i || length(sub(point, current[i - 1])) > 0.05);
  };

  const snapOne = (sidewalk: Position[]): Position[] => {
    if (isCurbStub(sidewalk)) return [];
    const points = steps(sidewalk);
    const curbs = withoutLawns(points.map(curb));
    const moved = points.flatMap((point, i) => {
      const here = curbs[i]?.beside, before = curbs[i - 1]?.beside;
      return [...(here && before ? between(before, here) : []), here ?? point];
    });
    // Drop interior points trapped deep inside a roadbed when crossing a wide corner.
    const trimmed = moved.filter((point, i) => i === 0 || i === moved.length - 1 || !insideRoad(point, -0.5));
    const deduped = trimmed.filter((point, i) => !i || length(sub(point, trimmed[i - 1])) > 0.05);
    if (deduped.length < 2) return [];
    return addBendCollars(wrapWithinLine(deduped), 0.6);
  };

  /** Trims endpoint overshoot past a corner's 0.5 m straight collar along its arm, clipping 2-point blocks too. */
  const trimEndAtTangent = (line: Position[], atEnd: boolean, tangent: Position, arm: Position): Position[] => {
    const copy = atEnd ? [...line] : [...line].reverse();
    while (copy.length > 2) {
      const last = copy[copy.length - 1];
      if (dot(sub(last, tangent), arm) < 0.5) copy.pop();
      else break;
    }
    if (copy.length >= 2) {
      const prev = copy[copy.length - 2];
      const last = copy[copy.length - 1];
      const sPrev = dot(sub(prev, tangent), arm);
      const sLast = dot(sub(last, tangent), arm);
      if (sLast < 0.5 && sPrev > 0.5) {
        copy[copy.length - 1] = along(prev, sub(last, prev), (sPrev - 0.5) / (sPrev - sLast));
      }
    }
    return atEnd ? copy : copy.reverse();
  };

  /** Bridges separate sidewalk polylines ending near the same rounded corner. */
  const bridgeCorners = (items: CurbSidewalk[]): CurbSidewalk[] => {
    if (!swCorners.length || items.length < 2) return items;
    const active = items.map((item) => ({ line: [...item.line], surface: item.surface }));
    const headingAway = (line: Position[], atEnd: boolean): Position | undefined =>
      atEnd ? unit(sub(line[line.length - 1], line[line.length - 2])) : unit(sub(line[0], line[1]));

    for (const { corner, sw } of swCorners) {
      const findEnd = (tangent: Position, arm: Position, exclude?: number) => {
        let best: { idx: number; atEnd: boolean; dist: number; alongDist: number } | undefined;
        for (let i = 0; i < active.length; i++) {
          if (i === exclude || active[i].line.length < 2) continue;
          for (const atEnd of [false, true]) {
            const pt = atEnd ? active[i].line[active[i].line.length - 1] : active[i].line[0];
            const s = alongArm(pt, tangent, arm, bridgeReach, 4.5);
            if (s === undefined) continue;
            // Line should approach the corner (its outward endpoint direction points toward the junction).
            const dir = headingAway(active[i].line, atEnd);
            if (!dir || dot(dir, arm) > -0.5) continue;
            const dist = length(sub(pt, tangent));
            if (!best || dist < best.dist) best = { idx: i, atEnd, dist, alongDist: s };
          }
        }
        return best;
      };

      const onA = findEnd(sw.start, corner.armA);
      if (!onA) continue;
      const onB = findEnd(sw.end, corner.armB, onA.idx);
      if (!onB) continue;

      const sA = active[onA.idx].surface;
      const sB = active[onB.idx].surface;
      // Only merge if surfaces match, or one is default (undefined).
      if (sA && sB && sA !== sB) continue;

      const first = trimEndAtTangent(active[onA.idx].line, onA.atEnd, sw.start, corner.armA);
      const second = trimEndAtTangent(active[onB.idx].line, onB.atEnd, sw.end, corner.armB);
      const orientedFirst = onA.atEnd ? first : [...first].reverse();
      const orientedSecond = onB.atEnd ? [...second].reverse() : second;
      const mergedLine = [...orientedFirst, ...sw.arc(false), ...orientedSecond]
        .filter((p, i, arr) => !i || length(sub(p, arr[i - 1])) > 0.05);

      active[onA.idx] = { line: mergedLine, surface: sA ?? sB };
      active[onB.idx] = { line: [], surface: undefined };
    }
    return active.filter((item) => item.line.length >= 2);
  };

  /**
   * Leaves out the stretches that go over a street, as sidewalks draw above the roads: a crosswalk is painted there.
   * One that runs beside a street stays whole, also where the street is drawn wider than it is, and so does one that
   * goes over a lane or a driveway. Each end stops with its rounded tip at the curb.
   */
  const clearOfStreets = (line: Position[]): Position[][] => {
    const inTheWay = (point: Position, heading: Position) => streetSegments.length > 0 && stubGrid(point).some((segment) => {
      const reach = streets[segment.street].width / 2 + half - curbOverlap - 0.2;
      const street = unit(sub(segment.b, segment.a));
      return street !== undefined && Math.abs(dot(heading, street)) < overStreet && nearest(point, segment).distance < reach;
    });
    const pieces: Position[][] = [];
    let piece: Position[] = [];
    const finish = () => {
      if (piece.length > 1 && lineLength(piece) >= minPiece) pieces.push(piece);
      piece = [];
    };
    for (let i = 1; i < line.length; i++) {
      const span = sub(line[i], line[i - 1]), heading = unit(span);
      if (!heading) continue;
      const count = Math.max(1, Math.ceil(length(span) / crossingStep));
      let last: Position | undefined;
      for (let k = 0; k <= count; k++) {
        const point = along(line[i - 1], span, k / count);
        if (inTheWay(point, heading)) {
          if (last) piece.push(last);
          last = undefined;
          finish();
        } else {
          if (!piece.length) piece.push(point);
          last = point;
        }
      }
      if (last) piece.push(last);
    }
    finish();
    return pieces.map((points) => points.filter((point, i) => !i || length(sub(point, points[i - 1])) > 0.01));
  };

  /** Computes the link path from `inside`, its next point back, through `end`, to the moved curb sidewalk. */
  const link = (inside: Position, end: Position): Position[] | undefined => {
    const here = curb(end);
    if (!here || here.gap <= touch) return;
    const back = sub(inside, end), size = length(back);
    const start = size ? along(end, back, Math.min(1, width / size)) : end;
    for (let walked = 0.25; size && walked <= here.gap * 2 + curbOverlap; walked += 0.25) {
      const ahead = along(end, back, -walked / size);
      const gap = curb(ahead)?.gap;
      if (gap === undefined) break;
      if (gap <= -curbOverlap) return [start, ahead];
    }
    return [start, end, here.beside];
  };

  return {
    line: snapOne,
    /** Snaps, filters curb stubs, bridges separate ways around corners, and deduplicates overlapping ribbons. */
    lines(sidewalks: CurbSidewalk[]): CurbSidewalk[] {
      const snapped = sidewalks.flatMap((sw) => {
        const line = snapOne(sw.line);
        return line.length >= 2 ? [{ line, surface: sw.surface }] : [];
      });
      // Deduplicate within surface groups first, keeping surfaced entries ahead of plain ones.
      const bySurface = new Map<string, Position[][]>();
      for (const item of snapped) {
        const key = item.surface ?? '';
        const list = bySurface.get(key);
        if (list) list.push(item.line);
        else bySurface.set(key, [item.line]);
      }
      const deduped: CurbSidewalk[] = [];
      for (const [key, group] of bySurface) {
        for (const line of dedupeAndStitch(group, 1.2)) {
          deduped.push({ line, ...(key ? { surface: key } : {}) });
        }
      }
      // If a plain (unsurfaced) sidewalk duplicates a surfaced sidewalk on the same curb, prefer the surfaced one.
      const surfacedSegs = segmentsOf(deduped.filter((d) => d.surface).map((d) => ({ line: d.line, width: 0 })));
      const surfacedGrid = segmentGrid(surfacedSegs, 1.5);
      const filtered = deduped.filter((item) => {
        if (item.surface || !surfacedSegs.length) return true;
        const pts = steps(item.line);
        const covered = pts.filter((p) => surfacedGrid(p).some((seg) => nearest(p, seg).distance <= 1.2)).length;
        return covered < pts.length * 0.8;
      });
      return bridgeCorners(filtered).flatMap((item) => clearOfStreets(addBendCollars(item.line, 0.6))
        .map((line) => ({ ...item, line })));
    },
    link,
    /**
     * Extends either endpoint of a footpath that met a raw mapped sidewalk so it reaches the moved curb sidewalk
     * directly, with no overlapping stub piece.
     */
    extendFootpath(footpath: Position[], rawSidewalks: Position[][]): Position[] {
      if (footpath.length < 2 || !rawSidewalks.length) return footpath;
      const nearRaw = segmentGrid(segmentsOf(rawSidewalks.map((line) => ({ line, width: 0 }))));
      const touchesRaw = (pt: Position) => nearRaw(pt).some((seg) => nearest(pt, seg).distance <= touch);
      const extendEnd = (end: Position, inside: Position): Position[] => {
        if (!touchesRaw(end)) return [end];
        const here = curb(end);
        if (!here || here.gap <= touch) return [end];
        const back = sub(inside, end), size = length(back);
        for (let walked = 0.25; size && walked <= here.gap * 2 + curbOverlap; walked += 0.25) {
          const ahead = along(end, back, -walked / size);
          const gap = curb(ahead)?.gap;
          if (gap === undefined) break;
          if (gap <= -curbOverlap) return [ahead];
        }
        return [end, here.beside];
      };
      const startExt = extendEnd(footpath[0], footpath[1]).reverse();
      const endExt = extendEnd(footpath[footpath.length - 1], footpath[footpath.length - 2]);
      const middle = footpath.slice(1, -1);
      return [...startExt, ...middle, ...endExt].filter((p, i, arr) => !i || length(sub(p, arr[i - 1])) > 0.05);
    },
  };
}
