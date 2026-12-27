import { along, length, nearest, sub } from './ground-geometry';
import type { Position, Segment } from './ground-geometry';

const minStep = 0.05;
const parallelCos = 0.94;
const stitchCos = 0.7;
const collinearOffset = 0.05;

function cleanLine(line: Position[]): Position[] {
  const out: Position[] = [];
  for (const point of line) {
    const prev = out.at(-1);
    if (!prev || length(sub(point, prev)) >= minStep) out.push(point);
  }
  return out;
}

function unit(v: Position): Position | undefined {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
}

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];

/** Projects `p` onto the infinite line through `a -> b`, returning the fraction along `a -> b`. */
function projectT(p: Position, a: Position, d: Position, lenSq: number): number {
  return lenSq > 0 ? ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / lenSq : 0;
}

/**
 * Returns the covered intervals `[t0, t1]` along segment `a -> b` (fraction in `[0, 1]`) where an
 * accepted parallel segment lies within `tolerance`.
 */
function coveredSpans(a: Position, b: Position, dir: Position, len: number, candidates: Segment[], tolerance: number): [number, number][] {
  const d = sub(b, a);
  const lenSq = len * len;
  const spans: [number, number][] = [];
  for (const seg of candidates) {
    const segDir = unit(sub(seg.b, seg.a));
    if (!segDir || Math.abs(dot(dir, segDir)) <= parallelCos) continue;
    const tA = projectT(seg.a, a, d, lenSq);
    const tB = projectT(seg.b, a, d, lenSq);
    const lo = Math.max(0, Math.min(tA, tB));
    const hi = Math.min(1, Math.max(tA, tB));
    if (hi - lo <= 1e-4) continue;
    // Check perpendicular distance at both ends and the midpoint of the overlapping span.
    const pLo = along(a, d, lo);
    const pHi = along(a, d, hi);
    const pMid = along(a, d, (lo + hi) / 2);
    if (
      nearest(pLo, seg).distance <= tolerance
      && nearest(pHi, seg).distance <= tolerance
      && nearest(pMid, seg).distance <= tolerance
    ) {
      spans.push([lo, hi]);
    }
  }
  if (spans.length <= 1) return spans;
  spans.sort((x, y) => x[0] - y[0]);
  const merged: [number, number][] = [spans[0]];
  for (let i = 1; i < spans.length; i++) {
    const last = merged[merged.length - 1];
    if (spans[i][0] <= last[1] + 1e-4) last[1] = Math.max(last[1], spans[i][1]);
    else merged.push(spans[i]);
  }
  return merged;
}

/** Subtracts covered `[t0, t1]` intervals from `[0, 1]`. */
function uncoveredSpans(covered: [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let cursor = 0;
  for (const [lo, hi] of covered) {
    if (lo > cursor + 1e-4) out.push([cursor, lo]);
    cursor = Math.max(cursor, hi);
  }
  if (cursor < 1 - 1e-4) out.push([cursor, 1]);
  return out;
}

/** Drops vertices whose perpendicular distance from the chord between neighbours is tiny. */
function simplifyCollinear(line: Position[]): Position[] {
  if (line.length <= 2) return line;
  const out: Position[] = [line[0]];
  for (let i = 1; i < line.length - 1; i++) {
    const prev = out[out.length - 1];
    const curr = line[i];
    const next = line[i + 1];
    const seg: Segment = { a: prev, b: next, street: 0, at: 0 };
    if (nearest(curr, seg).distance >= collinearOffset) out.push(curr);
  }
  out.push(line[line.length - 1]);
  return out;
}

/**
 * Deduplicates overlapping tile-buffer segments and stitches meeting fragments into continuous
 * polylines. Lines and `tolerance` are in metres.
 */
export function dedupeAndStitch(lines: Position[][], tolerance = 1.0): Position[][] {
  const cleaned = lines.map(cleanLine).filter((line) => line.length >= 2);
  if (cleaned.length <= 1) return cleaned.map(simplifyCollinear);

  // Process longer lines first so continuous geometry establishes the canonical segments.
  const lineLength = (line: Position[]) =>
    line.slice(1).reduce((sum, p, i) => sum + length(sub(p, line[i])), 0);
  const ordered = cleaned.map((line) => ({ line, size: lineLength(line) }))
    .sort((a, b) => b.size - a.size);

  // Grid updated incrementally as each accepted run is added.
  const accepted: Segment[] = [];
  const runs: Position[][] = [];
  const cell = 50;
  const grid = new Map<string, Segment[]>();
  const addSegment = (seg: Segment) => {
    accepted.push(seg);
    const minX = Math.floor((Math.min(seg.a[0], seg.b[0]) - tolerance) / cell);
    const maxX = Math.floor((Math.max(seg.a[0], seg.b[0]) + tolerance) / cell);
    const minY = Math.floor((Math.min(seg.a[1], seg.b[1]) - tolerance) / cell);
    const maxY = Math.floor((Math.max(seg.a[1], seg.b[1]) + tolerance) / cell);
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        const key = `${x},${y}`;
        const list = grid.get(key);
        if (list) list.push(seg);
        else grid.set(key, [seg]);
      }
    }
  };
  const nearAccepted = (a: Position, b: Position): Segment[] => {
    const minX = Math.floor((Math.min(a[0], b[0]) - tolerance) / cell);
    const maxX = Math.floor((Math.max(a[0], b[0]) + tolerance) / cell);
    const minY = Math.floor((Math.min(a[1], b[1]) - tolerance) / cell);
    const maxY = Math.floor((Math.max(a[1], b[1]) + tolerance) / cell);
    const seen = new Set<Segment>();
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        const list = grid.get(`${x},${y}`);
        if (list) for (const seg of list) seen.add(seg);
      }
    }
    return [...seen];
  };

  for (const { line } of ordered) {
    let current: Position[] = [];
    const flush = () => {
      if (current.length >= 2) {
        const kept = cleanLine(current);
        if (kept.length >= 2) {
          runs.push(kept);
          for (let k = 1; k < kept.length; k++) addSegment({ a: kept[k - 1], b: kept[k], street: 0, at: k - 1 });
        }
      }
      current = [];
    };

    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const d = sub(b, a);
      const len = length(d);
      const dir = unit(d);
      if (!dir || len < minStep) continue;

      const covered = coveredSpans(a, b, dir, len, nearAccepted(a, b), tolerance);
      if (covered.length === 0) {
        if (!current.length) current.push(a);
        current.push(b);
        continue;
      }
      const open = uncoveredSpans(covered);
      for (const [lo, hi] of open) {
        const pieceLen = (hi - lo) * len;
        if (pieceLen < minStep) continue;
        const p0 = along(a, d, lo);
        const p1 = along(a, d, hi);
        if (lo > 1e-4) flush();
        if (!current.length) current.push(p0);
        current.push(p1);
        if (hi < 1 - 1e-4) flush();
      }
      if (open.length === 0) flush();
    }
    flush();
  }

  // Stitch meeting endpoints with compatible heading alignment using a spatial hash grid.
  const active: (Position[] | undefined)[] = runs.map((line) => [...line]);
  const endDir = (line: Position[], atEnd: boolean): Position | undefined =>
    atEnd ? unit(sub(line[line.length - 1], line[line.length - 2])) : unit(sub(line[0], line[1]));

  const stitchCell = Math.max(tolerance * 2, 4);
  const cellKey = (cx: number, cy: number) => `${cx},${cy}`;
  type EndRef = { idx: number; atEnd: boolean; pt: Position; dir: Position };
  const endGrid = new Map<string, EndRef[]>();
  const addEnd = (idx: number, atEnd: boolean) => {
    const line = active[idx];
    if (!line || line.length < 2) return;
    const dir = endDir(line, atEnd);
    if (!dir) return;
    const pt = atEnd ? line[line.length - 1] : line[0];
    const key = cellKey(Math.floor(pt[0] / stitchCell), Math.floor(pt[1] / stitchCell));
    const list = endGrid.get(key);
    const ref: EndRef = { idx, atEnd, pt, dir };
    if (list) list.push(ref);
    else endGrid.set(key, [ref]);
  };
  for (let i = 0; i < active.length; i++) {
    addEnd(i, false);
    addEnd(i, true);
  }
  const nearbyEnds = (pt: Position): EndRef[] => {
    const cx = Math.floor(pt[0] / stitchCell);
    const cy = Math.floor(pt[1] / stitchCell);
    const out: EndRef[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = endGrid.get(cellKey(cx + dx, cy + dy));
        if (list) for (const ref of list) out.push(ref);
      }
    }
    return out;
  };

  for (let i = 0; i < active.length; i++) {
    let extended = true;
    while (extended && active[i]) {
      extended = false;
      const lineI = active[i]!;
      if (lineI.length < 2) break;
      let best: { iEnd: boolean; j: number; jEnd: boolean; score: number } | undefined;
      for (const iEnd of [false, true]) {
        const pi = iEnd ? lineI[lineI.length - 1] : lineI[0];
        const di = endDir(lineI, iEnd);
        if (!di) continue;
        for (const cand of nearbyEnds(pi)) {
          if (cand.idx === i || !active[cand.idx]) continue;
          const lineJ = active[cand.idx]!;
          const pj = cand.atEnd ? lineJ[lineJ.length - 1] : lineJ[0];
          // Guard against stale grid entries after an earlier merge.
          if (length(sub(pj, cand.pt)) > 1e-6) continue;
          const dist = length(sub(pi, pj));
          if (dist > tolerance) continue;
          const dj = endDir(lineJ, cand.atEnd);
          if (!dj) continue;
          const align = dot(di, [-dj[0], -dj[1]]);
          if (align <= stitchCos) continue;
          const score = align - dist / (tolerance + 1e-6) * 0.2;
          if (!best || score > best.score) best = { iEnd, j: cand.idx, jEnd: cand.atEnd, score };
        }
      }
      if (best) {
        const first = best.iEnd ? lineI : [...lineI].reverse();
        const lineJ = active[best.j]!;
        const second = best.jEnd ? [...lineJ].reverse() : lineJ;
        const gap = length(sub(first[first.length - 1], second[0]));
        active[i] = gap < minStep * 2 ? [...first, ...second.slice(1)] : [...first, ...second];
        active[best.j] = undefined;
        addEnd(i, false);
        addEnd(i, true);
        extended = true;
      }
    }
  }

  // Filter out degenerate lines that might have ended up zero-length.
  return active.filter((line): line is Position[] => Boolean(line && line.length >= 2))
    .map(cleanLine).filter((line) => line.length >= 2).map(simplifyCollinear);
}

/**
 * Inserts short straight collars flanking every bend sharper than ~4° so WebGL line-dasharray
 * joints stay perpendicular along straight segments instead of shearing toward the miter vertex.
 */
export function addBendCollars(line: Position[], collar = 0.6): Position[] {
  if (line.length < 3 || collar <= 0) return line;
  const out: Position[] = [line[0]];
  for (let i = 1; i < line.length - 1; i++) {
    const prev = line[i - 1];
    const curr = line[i];
    const next = line[i + 1];
    const inVec = sub(curr, prev);
    const outVec = sub(next, curr);
    const inLen = length(inVec);
    const outLen = length(outVec);
    const uIn = unit(inVec);
    const uOut = unit(outVec);
    if (uIn && uOut && dot(uIn, uOut) < 0.9975) {
      if (inLen > collar * 2.5) {
        const before = along(curr, uIn, -collar);
        if (length(sub(before, out[out.length - 1])) > 0.15) out.push(before);
      }
      out.push(curr);
      if (outLen > collar * 2.5) {
        out.push(along(curr, uOut, collar));
      }
    } else {
      out.push(curr);
    }
  }
  out.push(line[line.length - 1]);
  return cleanLine(out);
}
