import { along, length, nearest, push, segmentGrid, segmentsOf, sub, touch } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';
import { dedupeAndStitch } from './line-stitch';
import { computeLoweredKerbs } from './lowered-kerbs';
import type { BuildingPoly, ExplicitKerb, LoweredKerb } from './lowered-kerbs';
import { computeSlabJoints } from './slab-joints';
import type { SlabJoint } from './slab-joints';
import type { Corner } from './street-corners';

export type { BuildingPoly, ExplicitKerb, LoweredKerb, SlabJoint };

/**
 * Puts sidewalks against the curb. OpenStreetMap maps a sidewalk as a line where people walk, often a few metres from
 * the street as the map draws it, which would leave a strip of bare land between the two.
 *
 * Because the map draws curb sidewalks below non-service streets and rounded corners, the GPU cleanly clips the
 * street-facing edge of every sidewalk and corner arc. Only straight snapping, kink cleanup, deduplication, and
 * standalone concentric corner arcs are needed here.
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
/** A piece of sidewalk shorter than this is left out. */
const minPiece = 1.5;
/** Max distance from a corner's sidewalk tangent point to emit a concentric corner arc bridging both arms. */
const bridgeReach = 10;

/** How far a sidewalk is from its place at the curb, and that place. */
type Curb = { gap: number; beside: Position; corner?: boolean };
export type CurbSidewalk = { line: Position[]; surface?: string };

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const unit = (v: Position): Position | undefined => {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
};

function lineLength(line: Position[]): number {
  let total = 0;
  for (let i = 1; i < line.length; i++) total += length(sub(line[i], line[i - 1]));
  return total;
}

/** The points along a line, no more than `step` metres apart. */
function stepsAlong(line: Position[]): Position[] {
  const out: Position[] = [];
  for (let i = 0; i < line.length; i++) {
    const from = line[i];
    const to = line[i + 1];
    if (!to) { out.push(from); continue; }
    const span = sub(to, from);
    const count = Math.max(1, Math.ceil(length(span) / step));
    for (let k = 0; k < count; k++) out.push(along(from, span, k / count));
  }
  return out;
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

/** Light Douglas-Peucker simplification so curved outer edges stay smooth instead of lumpy. */
function simplify(line: Position[], tolerance: number): Position[] {
  if (line.length <= 2) return line;
  const seg: Segment = { a: line[0], b: line[line.length - 1], street: 0, at: 0 };
  let maxDist = -1;
  let split = 0;
  for (let i = 1; i < line.length - 1; i++) {
    const d = nearest(line[i], seg).distance;
    if (d > maxDist) { maxDist = d; split = i; }
  }
  if (maxDist <= tolerance) return [line[0], line[line.length - 1]];
  const left = simplify(line.slice(0, split + 1), tolerance);
  const right = simplify(line.slice(split), tolerance);
  return [...left.slice(0, -1), ...right];
}

/** Spatial grid for rounded corners so `curb()` runs in O(1) instead of O(C). */
function cornerGrid(corners: Corner[], margin: number) {
  const cell = 50;
  const grid = new Map<string, Corner[]>();
  for (const corner of corners) {
    const reach = corner.radius + margin;
    for (let x = Math.floor((corner.centre[0] - reach) / cell); x <= Math.floor((corner.centre[0] + reach) / cell); x++) {
      for (let y = Math.floor((corner.centre[1] - reach) / cell); y <= Math.floor((corner.centre[1] + reach) / cell); y++) {
        push(grid, `${x},${y}`, corner);
      }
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
  if (turn > Math.abs(sweep) || distance * Math.max(Math.cos(turn), Math.cos(Math.abs(sweep) - turn)) > radius) return;
  return { gap: reach - distance, beside: along(centre, out, reach / distance), corner: true };
}

/** Of the places a sidewalk could take, the one at the curb nearest to it. A point well inside a street has none. */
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

/** The sidewalk centreline radius and tangent points concentric with a rounded corner. */
function cornerSidewalk(corner: Corner, half: number) {
  const swRadius = corner.radius - half + curbOverlap;
  if (swRadius <= 0.1) return;
  const start = along(corner.centre, sub(corner.start, corner.centre), swRadius / corner.radius);
  const end = along(corner.centre, sub(corner.end, corner.centre), swRadius / corner.radius);
  const segments = 12;
  const curve = Array.from({ length: segments + 1 }, (_, i): Position => {
    const angle = corner.from + corner.sweep * (i / segments);
    return [corner.centre[0] + swRadius * Math.cos(angle), corner.centre[1] + swRadius * Math.sin(angle)];
  });
  return { start, end, curve };
}

/** Distance along arm `arm` if `point` lies on its curb side near `tangent`, otherwise `undefined`. */
function alongArm(point: Position, tangent: Position, arm: Position, maxAlong: number, maxAcross: number): number | undefined {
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
      if (covered) flush();
      else {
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
  const streets = allStreets.filter((street) => !street.service);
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

  const isCurbStub = (line: Position[]): boolean => {
    if (line.length < 2 || lineLength(line) > maxStubLength) return line.length < 2;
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

  /** Subdivides between two snapped curb points to keep the line tight against curved curbs without folding back. */
  const between = (from: Position, to: Position, depth = 6): Position[] => {
    const span = sub(to, from);
    if (!depth || length(span) < 0.4) return [];
    const middle = along(from, span, 0.5);
    const place = curb(middle)?.beside;
    if (!place || length(sub(place, middle)) < stray) return [];
    if (length(sub(place, middle)) > length(span)) return [];
    if (dot(sub(place, from), span) < 0 || dot(sub(to, place), span) < 0) return [];
    return [...between(from, place, depth - 1), place, ...between(place, to, depth - 1)];
  };

  const snapOne = (sidewalk: Position[]): Position[] => {
    if (isCurbStub(sidewalk)) return [];
    const stepped = stepsAlong(sidewalk);
    const curbs = withoutLawns(stepped.map((point) => curb(point)));
    const moved = stepped.flatMap((point, i) => {
      const here = curbs[i]?.beside, before = curbs[i - 1]?.beside;
      return [...(here && before ? between(before, here) : []), here ?? point];
    });
    const cleaned = simplify(cleanKinks(moved), 0.05);
    return cleaned.length >= 2 ? cleaned : [];
  };

  /**
   * Emits standalone concentric corner arcs wherever snapped sidewalks approach both arms of a rounded corner.
   * Drawing corner arcs as separate features avoids brittle polyline splicing; overlapping edges merge cleanly
   * because `curb_sidewalks_edge` draws below the fills and `street_corners` clips the roadbed above.
   */
  const cornerArcs = (items: CurbSidewalk[]): CurbSidewalk[] => {
    if (!corners.length || !items.length) return [];
    const cell = 30;
    type Sample = { pt: Position; surface?: string };
    const grid = new Map<string, Sample[]>();
    for (const { line, surface } of items) {
      for (const pt of line) {
        push(grid, `${Math.floor(pt[0] / cell)},${Math.floor(pt[1] / cell)}`, { pt, surface });
      }
    }
    const nearby = (pt: Position): Sample[] => {
      const cx = Math.floor(pt[0] / cell);
      const cy = Math.floor(pt[1] / cell);
      const out: Sample[] = [];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const list = grid.get(`${cx + dx},${cy + dy}`);
          if (list) for (const s of list) out.push(s);
        }
      }
      return out;
    };

    const arcs: CurbSidewalk[] = [];
    for (const corner of corners) {
      const sw = cornerSidewalk(corner, half);
      if (!sw) continue;
      let bestA: { s: number; surface?: string } | undefined;
      let bestB: { s: number; surface?: string } | undefined;
      for (const sample of nearby(corner.centre)) {
        const sA = alongArm(sample.pt, sw.start, corner.armA, bridgeReach, 4.5);
        if (sA !== undefined && sA >= 0 && (!bestA || sA < bestA.s)) bestA = { s: sA, surface: sample.surface };
        const sB = alongArm(sample.pt, sw.end, corner.armB, bridgeReach, 4.5);
        if (sB !== undefined && sB >= 0 && (!bestB || sB < bestB.s)) bestB = { s: sB, surface: sample.surface };
      }
      if (!bestA || !bestB) continue;
      const startExt = along(sw.start, corner.armA, Math.max(0.5, Math.min(bridgeReach, bestA.s + 0.5)));
      const endExt = along(sw.end, corner.armB, Math.max(0.5, Math.min(bridgeReach, bestB.s + 0.5)));
      const surface = bestA.surface && bestA.surface === bestB.surface ? bestA.surface : undefined;
      arcs.push({ line: [startExt, ...sw.curve, endExt], ...(surface ? { surface } : {}) });
    }
    return arcs;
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

  return {
    line: snapOne,
    /** Snaps, deduplicates overlapping ribbons, subtracts plain overlaps under surfaced ones, and adds corner arcs. */
    lines(sidewalks: CurbSidewalk[]): CurbSidewalk[] {
      const snapped = sidewalks.flatMap((sw) => {
        const line = snapOne(sw.line);
        return line.length >= 2 ? [{ line, surface: sw.surface }] : [];
      });
      const bySurface = new Map<string, Position[][]>();
      for (const item of snapped) {
        const key = item.surface ?? '';
        const list = bySurface.get(key);
        if (list) list.push(item.line);
        else bySurface.set(key, [item.line]);
      }
      const dedupeTol = Math.max(1.6, width * 0.7);
      const deduped: CurbSidewalk[] = [];
      for (const [key, group] of bySurface) {
        for (const line of dedupeAndStitch(group, dedupeTol)) {
          deduped.push({ line, ...(key ? { surface: key } : {}) });
        }
      }
      const surfacedSegs = segmentsOf(deduped.filter((d) => d.surface).map((d) => ({ line: d.line, width: 0 })));
      const surfacedTol = Math.max(1.5, width * 0.65);
      const surfacedGrid = surfacedSegs.length ? segmentGrid(surfacedSegs, surfacedTol + 0.3) : undefined;
      const filtered: CurbSidewalk[] = [];
      for (const item of deduped) {
        if (item.surface || !surfacedGrid) {
          filtered.push(item);
        } else {
          for (const piece of subtractCovered(item.line, surfacedGrid, surfacedTol)) {
            filtered.push({ line: piece });
          }
        }
      }
      return [...filtered, ...cornerArcs(filtered)];
    },
    link,
    extendFootpath(footpath: Position[], rawSidewalks: Position[][]): Position[] {
      return makeFootpathExtender(rawSidewalks)(footpath);
    },
    extendFootpaths(footpaths: Position[][], rawSidewalks: Position[][]): Position[][] {
      const extend = makeFootpathExtender(rawSidewalks);
      return footpaths.map(extend);
    },
    loweredKerbs(curbLines: CurbSidewalk[], explicitKerbs: ExplicitKerb[] = [], buildings: BuildingPoly[] = []): LoweredKerb[] {
      return computeLoweredKerbs(allStreets, allCorners, curbLines, width, explicitKerbs, buildings);
    },
    slabJoints(curbLines: CurbSidewalk[], kerbs: LoweredKerb[] = []): SlabJoint[] {
      return computeSlabJoints(curbLines, kerbs, width);
    },
  };
}
