import { along, length, nearest, push, segmentGrid, segmentsOf, sub, touch } from './ground-geometry';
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
/** Isolated sidewalk fragments shorter than this whose ends both touch roads (refuge stubs) are dropped. */
const minIsolatedPiece = 4.5;
/** Max distance from a corner's sidewalk tangent point to bridge two separate sidewalk ways. */
const bridgeReach = 10;
/** Length of each sloped ramp wing flanking a lowered kerb apron at a driveway or alley mouth. */
const kerbWingLength = 0.85;

/** How far a sidewalk is from its place at the curb, and that place. */
type Curb = { gap: number; beside: Position; corner?: boolean };
export type CurbSidewalk = { line: Position[]; surface?: string };
export type SlabJoint = [Position, Position];
export type ExplicitKerb = { point: Position; kerb: 'lowered' | 'flush'; tactile?: boolean };
export type BuildingPoly = { minX: number; minY: number; maxX: number; maxY: number; ring: Position[] };
export type LoweredKerb = {
  apron: Position[];
  slopes: Position[][];
  wings: [Position, Position][];
  tactile?: Position[];
  center: Position;
  dir: Position;
  halfSpan: number;
  wingSpan: number;
  pedestrian?: boolean;
};

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Position, b: Position) => a[0] * b[1] - a[1] * b[0];
const unit = (v: Position): Position | undefined => {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
};

/** The points along a line, no more than a step apart, together with each point's local unit heading. */
function stepsWithHeading(line: Position[]): { point: Position; heading?: Position }[] {
  const out: { point: Position; heading?: Position }[] = [];
  for (let i = 0; i < line.length; i++) {
    const from = line[i];
    const to = line[i + 1];
    if (!to) {
      const prev = i > 0 ? unit(sub(from, line[i - 1])) : undefined;
      out.push({ point: from, heading: prev });
      continue;
    }
    const span = sub(to, from);
    const dir = unit(span);
    const count = Math.max(1, Math.ceil(length(span) / step));
    for (let k = 0; k < count; k++) out.push({ point: along(from, span, k / count), heading: dir });
  }
  return out;
}

function lineLength(line: Position[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += length(sub(line[i], line[i - 1]));
  return total;
}

/** Removes sharp self-reversals and tiny sawtooth detours produced at complex offset junctions. */
function cleanKinks(input: Position[]): Position[] {
  let line = input.filter((p, i) => !i || length(sub(p, input[i - 1])) > 0.05);
  for (let pass = 0; pass < 3 && line.length >= 3; pass++) {
    const next: Position[] = [line[0]];
    let changed = false;
    for (let i = 1; i < line.length - 1; i++) {
      const prev = next[next.length - 1];
      const curr = line[i];
      const after = line[i + 1];
      const vIn = sub(curr, prev);
      const vOut = sub(after, curr);
      const lenIn = length(vIn);
      const lenOut = length(vOut);
      if (lenIn < 0.05 || lenOut < 0.05) { changed = true; continue; }
      const uIn: Position = [vIn[0] / lenIn, vIn[1] / lenIn];
      const uOut: Position = [vOut[0] / lenOut, vOut[1] / lenOut];
      const reversal = dot(uIn, uOut) < -0.15;
      const sawtooth = lenIn < 3.5 && lenOut < 3.5 && length(sub(after, prev)) < 0.72 * (lenIn + lenOut);
      if (reversal || sawtooth) { changed = true; continue; }
      next.push(curr);
    }
    next.push(line[line.length - 1]);
    line = next;
    if (!changed) break;
  }
  return line;
}

function pointInRing(pt: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Spatial grid for rounded corners so `curb()` and corner queries run in O(1) instead of O(C). */
function cornerGrid(corners: Corner[], margin: number) {
  const cell = 50;
  const grid = new Map<string, Corner[]>();
  for (const corner of corners) {
    const reach = corner.radius + margin;
    const minX = Math.floor((corner.centre[0] - reach) / cell);
    const maxX = Math.floor((corner.centre[0] + reach) / cell);
    const minY = Math.floor((corner.centre[1] - reach) / cell);
    const maxY = Math.floor((corner.centre[1] + reach) / cell);
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) push(grid, `${x},${y}`, corner);
    }
  }
  return (point: Position) => grid.get(`${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`) ?? [];
}

/** Where a sidewalk of this half width sits against a street's straight curb (tucked under by `curbOverlap`). */
function besideStreet(
  point: Position,
  half: number,
  segment: Segment,
  street: Street,
  terminal: { start: boolean; end: boolean },
): Curb | undefined {
  const { t, distance } = nearest(point, segment);
  if (distance < touch) return;
  const dir = unit(sub(segment.b, segment.a));
  if (dir) {
    // At a T-junction stem end that terminates on another street, don't let its butt-capped end bulge the far-side curb.
    if (t <= 1e-4 && segment.at === 0 && terminal.start && dot(sub(point, segment.a), [-dir[0], -dir[1]]) > 0.15) return;
    if (t >= 1 - 1e-4 && segment.at === street.line.length - 2 && terminal.end && dot(sub(point, segment.b), dir) > 0.15) return;
  }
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
  return { gap: reach - distance, beside: along(centre, out, reach / distance), corner: true };
}

/** True if `point` lies tightly on a rounded corner's sidewalk arc and travels tangent to it (not radially into the road). */
function onCornerArc(point: Position, heading: Position, half: number, corners: Corner[]): boolean {
  for (const corner of corners) {
    const out = sub(point, corner.centre);
    const dist = length(out);
    const swRadius = corner.radius - half + curbOverlap;
    if (swRadius <= 0.1 || dist < 0.01) continue;
    if (Math.abs(dist - swRadius) > 0.45) continue;
    const radial: Position = [out[0] / dist, out[1] / dist];
    if (Math.abs(dot(heading, radial)) > 0.42) continue;
    const full = Math.PI * 2;
    const turn = ((Math.atan2(out[1], out[0]) - corner.from) * Math.sign(corner.sweep) % full + full) % full;
    if (turn <= Math.abs(corner.sweep) + 0.12) return true;
  }
  return false;
}

/**
 * Of the places a sidewalk could take, the one at the curb nearest to it. A point well inside a street has none.
 * When a point is genuinely on the outer side of a rounded corner arc, prefer the corner arc over straight curbs.
 */
function nearestCurb(curbs: (Curb | undefined)[], half: number): Curb | undefined {
  let bestCorner: Curb | undefined;
  let bestStreet: Curb | undefined;
  for (const curb of curbs) {
    if (!curb || curb.gap > widest || curb.gap < -half * 2) continue;
    if (curb.corner) {
      if (!bestCorner || curb.gap < bestCorner.gap) bestCorner = curb;
    } else if (!bestStreet || curb.gap < bestStreet.gap) {
      bestStreet = curb;
    }
  }
  if (bestCorner && bestCorner.gap >= -half && (!bestStreet || bestCorner.gap <= bestStreet.gap + 0.5)) return bestCorner;
  if (bestCorner && !bestStreet) return bestCorner;
  if (bestStreet && !bestCorner) return bestStreet;
  if (bestCorner && bestStreet) return bestCorner.gap < bestStreet.gap ? bestCorner : bestStreet;
  return undefined;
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
  const segments = 12;
  const arc = (reverse = false): Position[] => {
    const curve = Array.from({ length: segments + 1 }, (_, i): Position => {
      const t = reverse ? 1 - i / segments : i / segments;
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

/** Subtract segments of `line` that lie within `tolerance` of an already-kept parallel surfaced sidewalk. */
function subtractCovered(line: Position[], nearSurfaced: (p: Position) => Segment[], tolerance: number): Position[][] {
  const pieces: Position[][] = [];
  let current: Position[] = [];
  const flush = () => {
    if (current.length >= 2 && lineLength(current) >= minPiece) pieces.push(current);
    current = [];
  };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const span = sub(b, a);
    const len = length(span);
    const dir = unit(span);
    if (!dir || len < 0.05) continue;
    const count = Math.max(1, Math.ceil(len / 1.0));
    for (let k = 0; k < count; k++) {
      const p0 = along(a, span, k / count);
      const p1 = along(a, span, (k + 1) / count);
      const mid = along(a, span, (k + 0.5) / count);
      const covered = nearSurfaced(mid).some((seg) => {
        const sDir = unit(sub(seg.b, seg.a));
        return sDir && Math.abs(dot(dir, sDir)) > 0.85 && nearest(mid, seg).distance <= tolerance;
      });
      if (covered) {
        flush();
      } else {
        if (!current.length) current.push(p0);
        current.push(p1);
      }
    }
  }
  flush();
  return pieces;
}

/** Moves sidewalks to the curbs of the streets and rounded corners beside them, for lines and widths in metres. */
export function curbSidewalks(allStreets: Street[], allCorners: Corner[], width: number) {
  // Sidewalks follow streets, not service alleys or driveways.
  const streets = allStreets.filter((street) => !street.service);
  const serviceStreets = allStreets.filter((street) => street.service);
  const corners = allCorners.filter((corner) => !corner.service);
  const half = width / 2;
  const maxStreetHalf = Math.max(0, ...streets.map((street) => street.width / 2));
  const streetSegments = segmentsOf(streets);
  const near = segmentGrid(streetSegments, widest + half + maxStreetHalf);
  const stubGrid = segmentGrid(streetSegments, maxStreetHalf + half + 2);
  const meetsOtherStreet = (pt: Position, streetIdx: number) =>
    stubGrid(pt).some((seg) => seg.street !== streetIdx && nearest(pt, seg).distance <= streets[seg.street].width / 2 + 0.5);
  const terminalJunctions = streets.map((st, idx) => ({
    start: st.line.length >= 2 && meetsOtherStreet(st.line[0], idx),
    end: st.line.length >= 2 && meetsOtherStreet(st.line[st.line.length - 1], idx),
  }));
  const nearCorners = cornerGrid(corners, widest + 2);
  const swCorners = corners.flatMap((corner) => {
    const sw = cornerSidewalk(corner, half);
    return sw ? [{ corner, sw }] : [];
  });
  const swCornerCell = 40;
  const swCornerGrid = new Map<string, typeof swCorners>();
  for (const entry of swCorners) {
    const r = entry.corner.radius + widest + bridgeReach;
    const minX = Math.floor((entry.corner.centre[0] - r) / swCornerCell);
    const maxX = Math.floor((entry.corner.centre[0] + r) / swCornerCell);
    const minY = Math.floor((entry.corner.centre[1] - r) / swCornerCell);
    const maxY = Math.floor((entry.corner.centre[1] + r) / swCornerCell);
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) push(swCornerGrid, `${x},${y}`, entry);
    }
  }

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

  const curb = (point: Position) => {
    const localCorners = nearCorners(point);
    return nearestCurb([
      ...near(point).map((segment) => besideStreet(point, half, segment, streets[segment.street], terminalJunctions[segment.street])),
      ...localCorners.map((corner) => besideCorner(point, half, corner)),
    ], half);
  };

  /** The points between two at the curb that keep the line against it, so no land shows between it and the street. */
  const between = (from: Position, to: Position, depth = 6): Position[] => {
    const span = sub(to, from);
    if (!depth || length(span) < 0.4) return [];
    const middle = along(from, span, 0.5);
    const place = curb(middle)?.beside;
    if (!place || length(sub(place, middle)) < stray) return [];
    if (length(sub(place, middle)) > length(span)) return [];
    // Reject recursive curb picks that fold backward outside the [from, to] span.
    if (dot(sub(place, from), span) < 0 || dot(sub(to, place), span) < 0) return [];
    return [...between(from, place, depth - 1), place, ...between(place, to, depth - 1)];
  };

  /**
   * Replaces corner-crossing transitions within a snapped line with smooth concentric corner arcs.
   * Only checks corners whose spatial grid cells overlap the line's vertices.
   */
  const wrapWithinLine = (moved: Position[]): Position[] => {
    if (moved.length < 2 || !swCorners.length) return moved;
    const candidateSet = new Set<(typeof swCorners)[number]>();
    for (const p of moved) {
      const list = swCornerGrid.get(`${Math.floor(p[0] / swCornerCell)},${Math.floor(p[1] / swCornerCell)}`);
      if (list) for (const entry of list) candidateSet.add(entry);
    }
    if (!candidateSet.size) return moved;
    let current = moved;
    const appliedCentres: Position[] = [];
    for (const { corner, sw } of candidateSet) {
      if (current.length < 2) break;
      if (appliedCentres.some((c) => length(sub(c, corner.centre)) < 1.5)) continue;
      const onA: number[] = [];
      const onB: number[] = [];
      for (let i = 0; i < current.length; i++) {
        const p = current[i];
        if (length(sub(p, corner.centre)) > corner.radius + widest) continue;
        if (alongArm(p, sw.start, corner.armA, bridgeReach, 5) !== undefined) onA.push(i);
        if (alongArm(p, sw.end, corner.armB, bridgeReach, 5) !== undefined) onB.push(i);
      }
      if (!onA.length || !onB.length) continue;

      const aBeforeB = onA[0] + onA[onA.length - 1] < onB[0] + onB[onB.length - 1];
      const reverse = !aBeforeB;
      const startCandidates = reverse ? onB : onA;
      const endCandidates = reverse ? onA : onB;
      const startTan = reverse ? sw.end : sw.start;
      const startArm = reverse ? corner.armB : corner.armA;
      const endTan = reverse ? sw.start : sw.end;
      const endArm = reverse ? corner.armA : corner.armB;

      let entryIdx = -1;
      for (const idx of startCandidates) {
        const s = dot(sub(current[idx], startTan), startArm);
        if (s >= 0.5) entryIdx = idx;
      }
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
      // Avoid wildly jumping across unrelated offset streets at 5-way junctions.
      if (length(sub(current[entryIdx], arcPts[0])) > 6.5) continue;
      if (length(sub(current[exitIdx], arcPts[arcPts.length - 1])) > 6.5) continue;
      const before = current.slice(0, entryIdx + 1);
      const after = current.slice(exitIdx);
      if (length(sub(before[before.length - 1], arcPts[0])) < 0.35) before.pop();
      if (length(sub(after[0], arcPts[arcPts.length - 1])) < 0.35) after.shift();
      current = [...before, ...arcPts, ...after];
      appliedCentres.push(corner.centre);
    }
    return cleanKinks(current);
  };

  const snapOne = (sidewalk: Position[]): Position[] => {
    if (isCurbStub(sidewalk)) return [];
    const stepped = stepsWithHeading(sidewalk);
    const curbs = withoutLawns(stepped.map(({ point }) => curb(point)));
    const moved = stepped.flatMap(({ point }, i) => {
      const here = curbs[i]?.beside, before = curbs[i - 1]?.beside;
      return [...(here && before ? between(before, here) : []), here ?? point];
    });
    // Drop interior points trapped deep inside a roadbed when crossing a wide corner.
    const trimmed = moved.filter((point, i) => i === 0 || i === moved.length - 1 || !insideRoad(point, -0.5));
    const deduped = cleanKinks(trimmed);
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

  /** Bridges separate sidewalk polylines ending near the same rounded corner using spatial endpoint indexing. */
  const bridgeCorners = (items: CurbSidewalk[]): CurbSidewalk[] => {
    if (!swCorners.length || items.length < 2) return items;
    const active = items.map((item) => ({ line: [...item.line], surface: item.surface }));
    const headingAway = (line: Position[], atEnd: boolean): Position | undefined =>
      atEnd ? unit(sub(line[line.length - 1], line[line.length - 2])) : unit(sub(line[0], line[1]));

    const endCell = 25;
    type EndEntry = { idx: number; atEnd: boolean };
    const endGrid = new Map<string, EndEntry[]>();
    const indexItem = (idx: number) => {
      const line = active[idx].line;
      if (line.length < 2) return;
      for (const atEnd of [false, true]) {
        const pt = atEnd ? line[line.length - 1] : line[0];
        push(endGrid, `${Math.floor(pt[0] / endCell)},${Math.floor(pt[1] / endCell)}`, { idx, atEnd });
      }
    };
    for (let i = 0; i < active.length; i++) indexItem(i);

    const nearbyItems = (pt: Position): EndEntry[] => {
      const cx = Math.floor(pt[0] / endCell);
      const cy = Math.floor(pt[1] / endCell);
      const out: EndEntry[] = [];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = endGrid.get(`${cx + dx},${cy + dy}`);
          if (list) for (const e of list) out.push(e);
        }
      }
      return out;
    };

    const compatibleSurface = (a?: string, b?: string) => !a || !b || a === b || (a === 'concrete' && !b) || (b === 'concrete' && !a);

    for (const { corner, sw } of swCorners) {
      const findEnd = (tangent: Position, arm: Position, exclude?: number) => {
        let best: { idx: number; atEnd: boolean; dist: number } | undefined;
        for (const { idx, atEnd } of nearbyItems(tangent)) {
          if (idx === exclude || active[idx].line.length < 2) continue;
          const pt = atEnd ? active[idx].line[active[idx].line.length - 1] : active[idx].line[0];
          const s = alongArm(pt, tangent, arm, bridgeReach, 4.5);
          if (s === undefined) continue;
          const dir = headingAway(active[idx].line, atEnd);
          if (!dir || dot(dir, arm) > -0.5) continue;
          const dist = length(sub(pt, tangent));
          if (!best || dist < best.dist) best = { idx, atEnd, dist };
        }
        return best;
      };

      const onA = findEnd(sw.start, corner.armA);
      if (!onA) continue;
      const onB = findEnd(sw.end, corner.armB, onA.idx);
      if (!onB) continue;

      const sA = active[onA.idx].surface;
      const sB = active[onB.idx].surface;
      if (!compatibleSurface(sA, sB)) continue;

      const first = trimEndAtTangent(active[onA.idx].line, onA.atEnd, sw.start, corner.armA);
      const second = trimEndAtTangent(active[onB.idx].line, onB.atEnd, sw.end, corner.armB);
      const orientedFirst = onA.atEnd ? first : [...first].reverse();
      const orientedSecond = onB.atEnd ? [...second].reverse() : second;
      const mergedLine = [...orientedFirst, ...sw.arc(false), ...orientedSecond]
        .filter((p, i, arr) => !i || length(sub(p, arr[i - 1])) > 0.05);

      active[onA.idx] = { line: mergedLine, surface: sA ?? sB };
      active[onB.idx] = { line: [], surface: undefined };
      indexItem(onA.idx);
    }
    return active.filter((item) => item.line.length >= 2);
  };

  /**
   * Leaves out stretches that genuinely cross over a non-service street roadbed, while protecting rounded
   * corner arcs so curved corners never get notched. Ends stop cleanly at the curb, and tiny isolated
   * in-road refuge stubs are dropped so they never float as white blobs inside junctions.
   */
  const clearOfStreets = (line: Position[]): Position[][] => {
    if (!streetSegments.length) return [line];
    const samples: { point: Position; drop: boolean }[] = [];
    for (let i = 1; i < line.length; i++) {
      const span = sub(line[i], line[i - 1]);
      const heading = unit(span);
      if (!heading) continue;
      const count = Math.max(1, Math.ceil(length(span) / crossingStep));
      const startK = i === 1 ? 0 : 1;
      for (let k = startK; k <= count; k++) {
        const point = along(line[i - 1], span, k / count);
        const cornerProtected = onCornerArc(point, heading, half, nearCorners(point));
        let inTheWay = false;
        if (!cornerProtected) {
          for (const segment of stubGrid(point)) {
            const streetLine = streets[segment.street];
            const street = unit(sub(segment.b, segment.a));
            if (!street || Math.abs(dot(heading, street)) >= overStreet) continue;
            const { t, distance: dist } = nearest(point, segment);
            // Protect continuous sidewalks on the far side of a T-junction past a butt-capped stem end.
            if (t <= 1e-4 && segment.at === 0) {
              const overshoot = dot(sub(point, segment.a), [-street[0], -street[1]]);
              if (overshoot > 0.15) continue;
            } else if (t >= 1 - 1e-4 && segment.at === streetLine.line.length - 2) {
              const overshoot = dot(sub(point, segment.b), street);
              if (overshoot > 0.15) continue;
            }
            const halfW = streetLine.width / 2;
            const reach = Math.max(0.1, halfW - curbOverlap + 0.1);
            if (dist < reach) { inTheWay = true; break; }
          }
        }
        samples.push({ point, drop: inTheWay });
      }
    }
    if (samples.length < 2) return [];

    const pieces: Position[][] = [];
    let piece: Position[] = [];
    const finish = () => {
      if (piece.length > 1) {
        const cleaned = piece.filter((point, i) => !i || length(sub(point, piece[i - 1])) > 0.01);
        const len = lineLength(cleaned);
        if (cleaned.length >= 2 && len >= minPiece) {
          // Drop tiny isolated fragments completely wedged inside a junction/between carriageways.
          const bothInRoad = len < minIsolatedPiece
            && insideRoad(cleaned[0], half - curbOverlap + 0.3)
            && insideRoad(cleaned[cleaned.length - 1], half - curbOverlap + 0.3);
          if (!bothInRoad) pieces.push(cleaned);
        }
      }
      piece = [];
    };
    for (const sample of samples) {
      if (sample.drop) finish();
      else piece.push(sample.point);
    }
    finish();
    return pieces;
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

  const makeFootpathExtender = (rawSidewalks: Position[][]) => {
    const nearRaw = rawSidewalks.length ? segmentGrid(segmentsOf(rawSidewalks.map((line) => ({ line, width: 0 })))) : undefined;
    const touchesRaw = (pt: Position) => Boolean(nearRaw && nearRaw(pt).some((seg) => nearest(pt, seg).distance <= touch));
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
    return (footpath: Position[]): Position[] => {
      if (footpath.length < 2 || !nearRaw) return footpath;
      const startExt = extendEnd(footpath[0], footpath[1]).reverse();
      const endExt = extendEnd(footpath[footpath.length - 1], footpath[footpath.length - 2]);
      const middle = footpath.slice(1, -1);
      return [...startExt, ...middle, ...endExt].filter((p, i, arr) => !i || length(sub(p, arr[i - 1])) > 0.05);
    };
  };

  /**
   * Computes sunken-concrete lowered-kerb geometry where qualifying service alleys/driveways intersect
   * a sidewalk, plus pedestrian curb ramps ONLY where OpenStreetMap explicitly maps `kerb=lowered|flush`.
   */
  const loweredKerbs = (
    curbLines: CurbSidewalk[],
    explicitKerbs: ExplicitKerb[] = [],
    buildings: BuildingPoly[] = [],
  ): LoweredKerb[] => {
    const out: LoweredKerb[] = [];
    const seen = (pt: Position) => out.some((k) => length(sub(k.center, pt)) < 2.0);

    // Spatial grid for building footprints so phantom driveways entering buildings are skipped.
    const bCell = 40;
    const bGrid = new Map<string, BuildingPoly[]>();
    for (const b of buildings) {
      const minX = Math.floor(b.minX / bCell);
      const maxX = Math.floor(b.maxX / bCell);
      const minY = Math.floor(b.minY / bCell);
      const maxY = Math.floor(b.maxY / bCell);
      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) push(bGrid, `${x},${y}`, b);
      }
    }
    const pointInBuilding = (pt: Position): boolean => {
      const list = bGrid.get(`${Math.floor(pt[0] / bCell)},${Math.floor(pt[1] / bCell)}`);
      if (!list) return false;
      return list.some((b) =>
        pt[0] >= b.minX && pt[0] <= b.maxX && pt[1] >= b.minY && pt[1] <= b.maxY && pointInRing(pt, b.ring));
    };

    // Precompute polyline distances so ramps and aprons follow curved sidewalks cleanly.
    const polyMeta = curbLines.map(({ line }) => {
      const dists: number[] = [0];
      for (let i = 1; i < line.length; i++) dists.push(dists[i - 1] + length(sub(line[i], line[i - 1])));
      return { line, dists, total: dists[dists.length - 1] };
    });
    const atDist = (meta: (typeof polyMeta)[number], sRaw: number): Position => {
      const s = Math.max(0, Math.min(meta.total, sRaw));
      let lo = 0, hi = meta.dists.length - 2;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (meta.dists[mid] <= s) lo = mid;
        else hi = mid - 1;
      }
      const segLen = meta.dists[lo + 1] - meta.dists[lo];
      const t = segLen > 1e-6 ? (s - meta.dists[lo]) / segLen : 0;
      return along(meta.line[lo], sub(meta.line[lo + 1], meta.line[lo]), t);
    };
    const samplePoly = (meta: (typeof polyMeta)[number], sRaw: number): { pt: Position; tangent: Position; smoothness: number } | undefined => {
      const s = Math.max(0, Math.min(meta.total, sRaw));
      const pt = atDist(meta, s);
      const before = atDist(meta, s - 0.6);
      const after = atDist(meta, s + 0.6);
      const tBefore = unit(sub(pt, before));
      const tAfter = unit(sub(after, pt));
      const tangent = unit(sub(after, before)) ?? tAfter ?? tBefore;
      if (!tangent) return;
      const smoothness = tBefore && tAfter ? dot(tBefore, tAfter) : 1;
      return { pt, tangent, smoothness };
    };

    const roadNormalAt = (pt: Position, tangent: Position, fallbackDir?: Position): Position => {
      const normal: Position = [-tangent[1], tangent[0]];
      let bestDist = Infinity;
      let bestDir: Position | undefined;
      for (const sSeg of stubGrid(pt)) {
        const { t: st, distance } = nearest(pt, sSeg);
        if (distance < bestDist) {
          bestDist = distance;
          const onRoad = along(sSeg.a, sub(sSeg.b, sSeg.a), st);
          bestDir = unit(sub(onRoad, pt));
        }
      }
      const ref = bestDir ?? fallbackDir;
      if (!ref) return normal;
      return dot(ref, normal) >= 0 ? normal : [-normal[0], -normal[1]];
    };

    const buildBand = (
      meta: (typeof polyMeta)[number],
      s0Raw: number,
      s1Raw: number,
      frontOffset: number,
      backOffset: number,
      refRoadDir?: Position,
    ): { ring: Position[]; leftEdge: [Position, Position]; rightEdge: [Position, Position] } | undefined => {
      const s0 = Math.max(0, s0Raw);
      const s1 = Math.min(meta.total, s1Raw);
      if (s1 - s0 < 0.25) return;
      const steps = Math.max(2, Math.min(6, Math.ceil((s1 - s0) / 0.8)));
      const front: Position[] = [];
      const back: Position[] = [];
      for (let k = 0; k <= steps; k++) {
        const s = s0 + (s1 - s0) * (k / steps);
        const sample = samplePoly(meta, s);
        if (!sample) return;
        const n = roadNormalAt(sample.pt, sample.tangent, refRoadDir);
        front.push(along(sample.pt, n, frontOffset));
        back.push(along(sample.pt, n, backOffset));
      }
      const ring = [...front, ...back.slice().reverse(), front[0]];
      return { ring, leftEdge: [back[0], front[0]], rightEdge: [back[back.length - 1], front[front.length - 1]] };
    };

    const serviceExtendsLandward = (svcLine: Position[], hit: Position, landDir: Position, minReach: number): boolean => {
      let maxProj = 0;
      for (const p of svcLine) {
        const proj = dot(sub(p, hit), landDir);
        if (proj > maxProj) maxProj = proj;
        if (maxProj >= minReach) return true;
      }
      return false;
    };

    // 1. Vehicular lowered kerbs (sunken concrete driveway crossings) where service roads/alleys cross a sidewalk.
    if (serviceStreets.length && curbLines.length) {
      const serviceSegs = segmentsOf(serviceStreets);
      const maxSvcHalf = Math.max(0, ...serviceStreets.map((s) => s.width / 2));
      const nearService = segmentGrid(serviceSegs, maxSvcHalf + half + 2);

      for (const meta of polyMeta) {
        if (meta.total < 3.0) continue;
        const { line, dists } = meta;
        for (let i = 1; i < line.length; i++) {
          const a = line[i - 1];
          const b = line[i];
          const span = sub(b, a);
          const segLen = length(span);
          const dir = unit(span);
          if (!dir || segLen < 0.05) continue;
          // Query grid cells every ~20 m along the segment so long straight blocks never miss an alley in the middle.
          const probes = Math.max(2, Math.ceil(segLen / 20));
          const checked = new Set<Segment>();
          for (let p = 0; p <= probes; p++) {
            const pt = along(a, span, p / probes);
            for (const svcSeg of nearService(pt)) {
              if (checked.has(svcSeg)) continue;
              checked.add(svcSeg);
              const svc = serviceStreets[svcSeg.street];
              const svcVec = sub(svcSeg.b, svcSeg.a);
              const svcDir = unit(svcVec);
              if (!svcDir) continue;
              const sinA = Math.abs(cross(dir, svcDir));
              if (sinA < 0.65) continue;
              const denom = cross(span, svcVec);
              if (Math.abs(denom) < 1e-9) continue;
              const qp = sub(svcSeg.a, a);
              const t = cross(qp, svcVec) / denom;
              const u = cross(qp, span) / denom;
              if (t < -0.05 || t > 1.05 || u < -0.2 || u > 1.2) continue;
              const tClamped = Math.max(0, Math.min(1, t));
              const hit = along(a, span, tClamped);

              if (onCornerArc(hit, dir, half, nearCorners(hit))) continue;
              const sCenter = dists[i - 1] + tClamped * segLen;
              const sample = samplePoly(meta, sCenter);
              if (!sample || sample.smoothness < 0.88) continue;

              const roadDir = roadNormalAt(hit, sample.tangent);
              const landDir: Position = [-roadDir[0], -roadDir[1]];
              // Skip short dead stubs and driveways buried under buildings.
              if (!serviceExtendsLandward(svc.line, hit, landDir, half + 2.5)) continue;
              if (pointInBuilding(along(hit, landDir, half + 2.2))) continue;

              const halfSpan = Math.min(svc.width / (2 * sinA) + 0.25, 5.2);
              const wingSpan = halfSpan + kerbWingLength;
              if (out.some((k) => length(sub(k.center, hit)) < k.wingSpan + wingSpan + 0.5)) continue;

              const frontEdge = half + 0.04;
              const backEdge = -half;
              const apron = buildBand(meta, sCenter - halfSpan, sCenter + halfSpan, frontEdge, backEdge);
              const leftSlope = buildBand(meta, sCenter - wingSpan, sCenter - halfSpan, frontEdge, backEdge);
              const rightSlope = buildBand(meta, sCenter + halfSpan, sCenter + wingSpan, frontEdge, backEdge);
              if (!apron) continue;
              const slopes: Position[][] = [];
              const wings: [Position, Position][] = [apron.leftEdge, apron.rightEdge];
              if (leftSlope) { slopes.push(leftSlope.ring); wings.push(leftSlope.leftEdge); }
              if (rightSlope) { slopes.push(rightSlope.ring); wings.push(rightSlope.rightEdge); }
              out.push({
                apron: apron.ring,
                slopes,
                wings,
                center: hit,
                dir: sample.tangent,
                halfSpan,
                wingSpan,
              });
            }
          }
        }
      }
    }

    // 2. Pedestrian curb ramps ONLY where OpenStreetMap explicitly defines `kerb=lowered|flush`.
    if (explicitKerbs.length && curbLines.length) {
      const swSegs = segmentsOf(curbLines.map((c) => ({ line: c.line, width: 0 })));
      const nearSw = segmentGrid(swSegs, half + 2.2);
      for (const ek of explicitKerbs) {
        let best: { seg: Segment; t: number; pt: Position; dist: number } | undefined;
        for (const seg of nearSw(ek.point)) {
          const { t, distance } = nearest(ek.point, seg);
          if (distance <= half + 1.8 && (!best || distance < best.dist)) {
            best = { seg, t, pt: along(seg.a, sub(seg.b, seg.a), t), dist: distance };
          }
        }
        if (!best || seen(best.pt)) continue;
        const meta = polyMeta[best.seg.street];
        if (!meta || meta.total < 3.0) continue;
        const segLen = meta.dists[best.seg.at + 1] - meta.dists[best.seg.at];
        const sCenter = meta.dists[best.seg.at] + best.t * segLen;
        const sample = samplePoly(meta, sCenter);
        if (!sample || sample.smoothness < 0.85) continue;

        const rampHalfW = 0.85;
        const wingHalfW = 1.25;
        const frontEdge = half + 0.04;
        const backEdge = frontEdge - Math.min(1.2, width * 0.55);
        const apron = buildBand(meta, sCenter - rampHalfW, sCenter + rampHalfW, frontEdge, backEdge);
        const leftSlope = buildBand(meta, sCenter - wingHalfW, sCenter - rampHalfW, frontEdge, backEdge);
        const rightSlope = buildBand(meta, sCenter + rampHalfW, sCenter + wingHalfW, frontEdge, backEdge);
        if (!apron) continue;
        const slopes: Position[][] = [];
        const wings: [Position, Position][] = [apron.leftEdge, apron.rightEdge];
        if (leftSlope) { slopes.push(leftSlope.ring); wings.push(leftSlope.leftEdge); }
        if (rightSlope) { slopes.push(rightSlope.ring); wings.push(rightSlope.rightEdge); }
        const tactile = ek.tactile
          ? buildBand(meta, sCenter - rampHalfW + 0.1, sCenter + rampHalfW - 0.1, frontEdge - 0.12, frontEdge - 0.42)?.ring
          : undefined;
        out.push({
          apron: apron.ring,
          slopes,
          wings,
          ...(tactile ? { tactile } : {}),
          center: best.pt,
          dir: sample.tangent,
          halfSpan: rampHalfW,
          wingSpan: wingHalfW,
          pedestrian: true,
        });
      }
    }

    return out;
  };

  /**
   * Generates crisp, exact 2-point perpendicular concrete slab-joint segments along sidewalks.
   * Drawing explicit 2-point hairlines avoids MapLibre WebGL's line-dasharray round-join pie-wedge artifacts
   * on wide curved sidewalks. Concrete expansion joints continue across flat sunken vehicular aprons,
   * while skipping sloped wing zones, pedestrian ramps, and tight bends.
   */
  const slabJoints = (curbLines: CurbSidewalk[], kerbs: LoweredKerb[] = []): SlabJoint[] => {
    const spacing = Math.max(2.2, width * 1.15);
    const halfTick = Math.max(0.4, half - 0.14);
    const joints: SlabJoint[] = [];
    const kerbCell = 25;
    const kerbGrid = new Map<string, LoweredKerb[]>();
    for (const k of kerbs) {
      const cx = Math.floor(k.center[0] / kerbCell);
      const cy = Math.floor(k.center[1] / kerbCell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) push(kerbGrid, `${cx + dx},${cy + dy}`, k);
      }
    }
    const skipForKerb = (pt: Position) => {
      const list = kerbGrid.get(`${Math.floor(pt[0] / kerbCell)},${Math.floor(pt[1] / kerbCell)}`);
      if (!list) return false;
      return list.some((k) => {
        const delta = sub(pt, k.center);
        const s = Math.abs(dot(delta, k.dir));
        const perp = Math.abs(cross(delta, k.dir));
        if (perp > half + 0.6) return false;
        if (k.pedestrian) return s <= k.wingSpan + 0.35;
        // On sunken vehicular driveway crossings, keep slab joints on the flat deck and skip the sloped wing zones.
        return s >= k.halfSpan - 0.4 && s <= k.wingSpan + 0.4;
      });
    };

    const jointCell = 4;
    const minJointSpacing = 1.6;
    const emittedGrid = new Map<string, Position[]>();
    const tooClose = (pt: Position): boolean => {
      const cx = Math.floor(pt[0] / jointCell);
      const cy = Math.floor(pt[1] / jointCell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = emittedGrid.get(`${cx + dx},${cy + dy}`);
          if (list && list.some((other) => length(sub(other, pt)) < minJointSpacing)) return true;
        }
      }
      return false;
    };

    for (const { line, surface } of curbLines) {
      // Only plain default and concrete sidewalks get concrete slab expansion joints.
      if (surface && surface !== 'concrete') continue;
      if (line.length < 2) continue;
      // Precompute cumulative distances along the polyline.
      const dists: number[] = [0];
      for (let i = 1; i < line.length; i++) dists.push(dists[i - 1] + length(sub(line[i], line[i - 1])));
      const total = dists[dists.length - 1];
      if (total < spacing * 0.9) continue;

      const sampleAt = (s: number): Position => {
        let lo = 0, hi = dists.length - 2;
        while (lo < hi) {
          const mid = (lo + hi + 1) >> 1;
          if (dists[mid] <= s) lo = mid;
          else hi = mid - 1;
        }
        const segLen = dists[lo + 1] - dists[lo];
        const t = segLen > 1e-6 ? (s - dists[lo]) / segLen : 0;
        return along(line[lo], sub(line[lo + 1], line[lo]), t);
      };

      const startOffset = Math.min(spacing * 0.5, 1.2);
      for (let s = startOffset; s <= total - 0.8; s += spacing) {
        const pt = sampleAt(s);
        if (skipForKerb(pt) || tooClose(pt)) continue;
        // Measure tangent smoothly over both 0.9 m and 1.8 m windows so curved corners stay clean and kinks skip.
        const before = sampleAt(Math.max(0, s - 0.45));
        const after = sampleAt(Math.min(total, s + 0.45));
        const tBefore = unit(sub(pt, before));
        const tAfter = unit(sub(after, pt));
        if (tBefore && tAfter && dot(tBefore, tAfter) < 0.94) continue;
        const wideBefore = sampleAt(Math.max(0, s - 0.9));
        const wideAfter = sampleAt(Math.min(total, s + 0.9));
        const tWideBefore = unit(sub(pt, wideBefore));
        const tWideAfter = unit(sub(wideAfter, pt));
        if (tWideBefore && tWideAfter && dot(tWideBefore, tWideAfter) < 0.88) continue;
        const tangent = unit(sub(after, before));
        if (!tangent) continue;
        const normal: Position = [-tangent[1], tangent[0]];
        joints.push([along(pt, normal, -halfTick), along(pt, normal, halfTick)]);
        push(emittedGrid, `${Math.floor(pt[0] / jointCell)},${Math.floor(pt[1] / jointCell)}`, pt);
      }
    }
    return joints;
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
      // Subtract any plain-sidewalk segments already covered by a surfaced sidewalk so two ribbons never double up.
      const surfacedSegs = segmentsOf(deduped.filter((d) => d.surface).map((d) => ({ line: d.line, width: 0 })));
      const surfacedGrid = surfacedSegs.length ? segmentGrid(surfacedSegs, 1.5) : undefined;
      const filtered: CurbSidewalk[] = [];
      for (const item of deduped) {
        if (item.surface || !surfacedGrid) {
          filtered.push(item);
        } else {
          for (const piece of subtractCovered(item.line, surfacedGrid, 1.2)) {
            filtered.push({ line: piece });
          }
        }
      }
      return bridgeCorners(filtered).flatMap((item) => clearOfStreets(addBendCollars(item.line, 0.6))
        .map((line) => ({ ...item, line })));
    },
    link,
    extendFootpath(footpath: Position[], rawSidewalks: Position[][]): Position[] {
      return makeFootpathExtender(rawSidewalks)(footpath);
    },
    /** Extends a batch of footpaths using a single prebuilt spatial index over `rawSidewalks`. */
    extendFootpaths(footpaths: Position[][], rawSidewalks: Position[][]): Position[][] {
      const extend = makeFootpathExtender(rawSidewalks);
      return footpaths.map(extend);
    },
    loweredKerbs,
    slabJoints,
  };
}
