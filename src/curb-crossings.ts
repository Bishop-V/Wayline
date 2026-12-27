import { along, length, nearest, segmentGrid, segmentsOf, sub } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';
import type { Corner } from './street-corners';

/**
 * Clips crosswalk lines strictly between the drawn curbs of the street they cross, snaps slightly
 * skewed crossings perpendicular, pulls ends clear of rounded corners, and deduplicates overlapping
 * basemap/tile/street-marking features.
 */

export type RawCrossing = { line: Position[]; style?: string; unmarked?: boolean; fromMarkings?: boolean; implicit?: boolean };
export type ClippedCrossing = { line: Position[]; style: string; center: Position };

/** Crisp gutter margin inside both curbs so zebra bars never touch the sidewalk. */
export const curbInset = 0.55;
/** Crossings within 15° of perpendicular snap cleanly square across the road. */
const snapPerpendicularCos = Math.cos(15 * Math.PI / 180);
/** Maximum allowed skew from perpendicular (35°). */
const maxSkewCos = Math.cos(35 * Math.PI / 180);
/** Minimum angle between crossing and street (~20°) so parallel paths aren't treated as crossings. */
const minCrossSin = 0.34;
/** Minimum angle (30°) for implicit walkway/trail crossings so grazing lines aren't treated as crossings. */
const minImplicitCrossSin = 0.5;
/** Minimum perpendicular distance (m) an implicit path must reach on each side of a street centreline. */
const minImplicitReach = 1.5;
const minCrossingLength = 1.5;
const dedupeDistance = 3.5;

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Position, b: Position) => a[0] * b[1] - a[1] * b[0];
const unit = (v: Position): Position | undefined => {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
};

function intersection(a: Position, b: Position, c: Position, d: Position): Position | undefined {
  const r = sub(b, a);
  const s = sub(d, c);
  const denom = cross(r, s);
  if (Math.abs(denom) < 1e-9) return;
  const qp = sub(c, a);
  const t = cross(qp, s) / denom;
  const u = cross(qp, r) / denom;
  if (t >= -0.05 && t <= 1.05 && u >= -0.05 && u <= 1.05) return along(a, r, Math.max(0, Math.min(1, t)));
  return undefined;
}

function segmentsCloseOrCross(a1: Position, b1: Position, a2: Position, b2: Position, threshold: number): boolean {
  if (intersection(a1, b1, a2, b2)) return true;
  const s1: Segment = { a: a1, b: b1, street: 0, at: 0 };
  const s2: Segment = { a: a2, b: b2, street: 0, at: 0 };
  return (
    nearest(a1, s2).distance <= threshold
    || nearest(b1, s2).distance <= threshold
    || nearest(a2, s1).distance <= threshold
    || nearest(b2, s1).distance <= threshold
  );
}

function inCornerWedge(point: Position, { centre, radius, from, sweep }: Corner): boolean {
  const out = sub(point, centre);
  const dist = length(out);
  if (dist < 0.01 || dist >= radius + curbInset) return false;
  const full = Math.PI * 2;
  const turn = ((Math.atan2(out[1], out[0]) - from) * Math.sign(sweep) % full + full) % full;
  return turn <= Math.abs(sweep);
}

function buildCornerGrid(corners: Corner[]) {
  const cell = 40;
  const grid = new Map<string, Corner[]>();
  for (const corner of corners) {
    const r = corner.radius + curbInset + 1;
    const minX = Math.floor((corner.centre[0] - r) / cell);
    const maxX = Math.floor((corner.centre[0] + r) / cell);
    const minY = Math.floor((corner.centre[1] - r) / cell);
    const maxY = Math.floor((corner.centre[1] + r) / cell);
    for (let x = minX; x <= maxX; x++) {
      for (let y = minY; y <= maxY; y++) {
        const key = `${x},${y}`;
        const list = grid.get(key);
        if (list) list.push(corner);
        else grid.set(key, [corner]);
      }
    }
  }
  return (point: Position) => grid.get(`${Math.floor(point[0] / cell)},${Math.floor(point[1] / cell)}`) ?? [];
}

/** Pulls a crossing endpoint inward along `dir` toward `center` if it lands inside a rounded corner fillet. */
function clearCorners(end: Position, towardCenter: Position, nearCorners: (p: Position) => Corner[]): Position {
  let result = end;
  const span = length(sub(towardCenter, end));
  if (span < 0.1) return result;
  const stepDir = unit(sub(towardCenter, end))!;
  const maxWalk = Math.min(span * 0.45, 2.0);
  for (const corner of nearCorners(result)) {
    if (!inCornerWedge(result, corner)) continue;
    for (let walked = 0.25; walked <= maxWalk; walked += 0.25) {
      const candidate = along(result, stepDir, walked);
      if (!inCornerWedge(candidate, corner)) {
        result = candidate;
        break;
      }
    }
  }
  return result;
}

function stylePriority(raw: RawCrossing): number {
  if (raw.unmarked) return 100;
  const style = raw.style;
  if (raw.fromMarkings) {
    if (style && ['zebra', 'ladder', 'lines', 'dashes', 'dots', 'surface'].includes(style)) return 50;
    if (style === 'marked') return 30;
    if (style && style !== 'unknown') return 20;
    return 10;
  }
  if (raw.implicit) return 5;
  return 15; // Basemap fallback zebra.
}

/** Checks that a polyline reaches at least `minImplicitReach` perpendicularly away from `seg` on both sides. */
function reachesBothSides(
  line: Position[],
  beforeIdx: number,
  afterIdx: number,
  origin: Position,
  normal: Position,
): boolean {
  let maxNeg = 0;
  let maxPos = 0;
  for (let k = beforeIdx; k >= 0; k--) {
    const off = dot(sub(line[k], origin), normal);
    if (off < maxNeg) maxNeg = off;
    if (off > maxPos) maxPos = off;
    if (maxNeg <= -minImplicitReach && maxPos >= minImplicitReach) return true;
    // Stop scanning far away along the polyline to stay local to this crossing.
    if (k < beforeIdx && length(sub(line[k], origin)) > 25) break;
  }
  for (let k = afterIdx; k < line.length; k++) {
    const off = dot(sub(line[k], origin), normal);
    if (off < maxNeg) maxNeg = off;
    if (off > maxPos) maxPos = off;
    if (maxNeg <= -minImplicitReach && maxPos >= minImplicitReach) return true;
    if (k > afterIdx && length(sub(line[k], origin)) > 25) break;
  }
  return maxNeg <= -minImplicitReach && maxPos >= minImplicitReach;
}

/** Detects genuine crossings where an implicit walkway/trail polyline crosses a non-service street centreline. */
function implicitHits(
  line: Position[],
  streets: Street[],
  near: (p: Position) => Segment[],
): { point: Position; seg: Segment; dir: Position }[] {
  const hits: { point: Position; seg: Segment; dir: Position }[] = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1];
    const b = line[i];
    const segDir = unit(sub(b, a));
    if (!segDir) continue;
    const mid = along(a, sub(b, a), 0.5);
    const checked = new Set<Segment>();
    for (const s of [...near(a), ...near(mid), ...near(b)]) {
      if (checked.has(s)) continue;
      checked.add(s);
      if (streets[s.street].service) continue;
      const streetVec = sub(s.b, s.a);
      const streetDir = unit(streetVec);
      if (!streetDir) continue;
      const normal: Position = [-streetDir[1], streetDir[0]];
      const denom = cross(sub(b, a), streetVec);
      if (Math.abs(denom) >= 1e-9) {
        const qp = sub(s.a, a);
        const t = cross(qp, streetVec) / denom;
        const u = cross(qp, sub(b, a)) / denom;
        if (t > 0.001 && t < 0.999 && u >= -0.02 && u <= 1.02) {
          if (Math.abs(cross(segDir, streetDir)) < minImplicitCrossSin) continue;
          const p = along(a, sub(b, a), t);
          if (reachesBothSides(line, i - 1, i, p, normal)) {
            hits.push({ point: p, seg: s, dir: segDir });
          }
        }
      }
    }
  }
  // Shared-node crossings: an interior vertex lies within 0.5 m of the street centreline with arms on opposite sides.
  for (let i = 1; i < line.length - 1; i++) {
    const prev = line[i - 1];
    const v = line[i];
    const next = line[i + 1];
    const crossDir = unit(sub(next, prev));
    if (!crossDir) continue;
    const checked = new Set<Segment>();
    for (const s of near(v)) {
      if (checked.has(s)) continue;
      checked.add(s);
      if (streets[s.street].service) continue;
      const streetDir = unit(sub(s.b, s.a));
      if (!streetDir) continue;
      const { t, distance } = nearest(v, s);
      if (distance > 0.5 || t < -0.02 || t > 1.02) continue;
      const normal: Position = [-streetDir[1], streetDir[0]];
      const p = along(s.a, sub(s.b, s.a), Math.max(0, Math.min(1, t)));
      const offPrev = dot(sub(prev, p), normal);
      const offNext = dot(sub(next, p), normal);
      if (offPrev * offNext >= 0) continue;
      if (Math.abs(cross(crossDir, streetDir)) < minImplicitCrossSin) continue;
      if (hits.some((h) => h.seg.street === s.street && length(sub(h.point, p)) < 1.5)) continue;
      if (reachesBothSides(line, i - 1, i + 1, p, normal)) {
        hits.push({ point: p, seg: s, dir: crossDir });
      }
    }
  }
  return hits;
}

type Candidate = {
  line: [Position, Position];
  center: Position;
  dir: Position;
  style: string;
  unmarked: boolean;
  priority: number;
};

/** Clips and deduplicates crosswalks against all streets and their rounded corners. */
export function curbCrossings(
  streets: Street[],
  corners: Corner[],
  rawCrossings: RawCrossing[],
  options: { zebraPitch?: number } = {},
): ClippedCrossing[] {
  if (!rawCrossings.length || !streets.length) return [];
  const segments = segmentsOf(streets);
  const maxHalf = Math.max(0, ...streets.map((s) => s.width / 2));
  const near = segmentGrid(segments, maxHalf + 2);
  const nearCorners = buildCornerGrid(corners);
  const candidates: Candidate[] = [];

  for (const raw of rawCrossings) {
    if (raw.line.length < 2) continue;
    const rawDir = unit(sub(raw.line[raw.line.length - 1], raw.line[0]));
    if (!rawDir) continue;

    // Collect street intersections along every segment of the raw crossing.
    const hits: { point: Position; seg: Segment; dir: Position }[] = raw.implicit
      ? implicitHits(raw.line, streets, near)
      : [];
    if (!raw.implicit) {
      for (let i = 1; i < raw.line.length; i++) {
        const a = raw.line[i - 1];
        const b = raw.line[i];
        const segDir = unit(sub(b, a));
        if (!segDir) continue;
        const mid = along(a, sub(b, a), 0.5);
        const checked = new Set<Segment>();
        for (const s of [...near(a), ...near(mid), ...near(b)]) {
          if (checked.has(s)) continue;
          checked.add(s);
          const streetDir = unit(sub(s.b, s.a));
          if (!streetDir || Math.abs(cross(segDir, streetDir)) < minCrossSin) continue;
          const p = intersection(a, b, s.a, s.b);
          if (p) hits.push({ point: p, seg: s, dir: segDir });
        }
      }

      // Fallback for short / point-derived crossings that didn't quite cross a street centreline.
      if (!hits.length) {
        const mid = along(raw.line[0], sub(raw.line[raw.line.length - 1], raw.line[0]), 0.5);
        let best: { seg: Segment; point: Position; dist: number } | undefined;
        for (const s of near(mid)) {
          const street = streets[s.street];
          const streetDir = unit(sub(s.b, s.a));
          if (!streetDir || Math.abs(cross(rawDir, streetDir)) < minCrossSin) continue;
          const { t, distance } = nearest(mid, s);
          if (distance <= street.width / 2 + 1 && (!best || distance < best.dist)) {
            best = { seg: s, point: along(s.a, sub(s.b, s.a), t), dist: distance };
          }
        }
        if (best) hits.push({ point: best.point, seg: best.seg, dir: rawDir });
      }
    }

    // Build clipped curb-to-curb spans for each hit.
    const rawSpans: { a: Position; b: Position; dir: Position; streetWidth: number }[] = [];
    for (const { point, seg, dir: hitDir } of hits) {
      const street = streets[seg.street];
      const u = unit(sub(seg.b, seg.a));
      if (!u) continue;
      const n: Position = [-u[1], u[0]];
      let d: Position = dot(hitDir, n) >= 0 ? hitDir : [-hitDir[0], -hitDir[1]];
      const cos = dot(d, n);
      if (cos >= snapPerpendicularCos) {
        d = n;
      } else if (cos < maxSkewCos) {
        // Clamp angle toward the road normal.
        const sign = dot(d, u) >= 0 ? 1 : -1;
        const sin = Math.sqrt(Math.max(0, 1 - maxSkewCos * maxSkewCos));
        d = [n[0] * maxSkewCos + u[0] * sin * sign, n[1] * maxSkewCos + u[1] * sin * sign];
      }
      const effectiveCos = Math.max(maxSkewCos, dot(d, n));
      const usableHalf = Math.max(0, street.width / 2 - curbInset);
      if (usableHalf < 0.75) continue;
      const halfSpan = usableHalf / effectiveCos;
      const a = clearCorners(along(point, d, -halfSpan), point, nearCorners);
      const b = clearCorners(along(point, d, halfSpan), point, nearCorners);
      if (length(sub(b, a)) < minCrossingLength) continue;
      rawSpans.push({ a, b, dir: d, streetWidth: street.width });
    }

    // Merge closely adjacent parallel carriageways (divided roads) into one span.
    const merged: typeof rawSpans = [];
    for (const span of rawSpans) {
      const partner = merged.find((other) => {
        if (Math.abs(dot(other.dir, span.dir)) < 0.82) return false;
        const midA = along(other.a, sub(other.b, other.a), 0.5);
        const midB = along(span.a, sub(span.b, span.a), 0.5);
        const alongGap = Math.abs(dot(sub(midB, midA), other.dir));
        const sideGap = Math.abs(cross(sub(midB, midA), other.dir));
        return sideGap < 4.5 && alongGap <= (length(sub(other.b, other.a)) + length(sub(span.b, span.a))) / 2 + 2.5;
      });
      if (!partner) {
        merged.push({ ...span });
      } else {
        const origin = partner.a;
        const pts = [partner.a, partner.b, span.a, span.b];
        const ts = pts.map((p) => dot(sub(p, origin), partner.dir));
        const minT = Math.min(...ts);
        const maxT = Math.max(...ts);
        partner.a = along(origin, partner.dir, minT);
        partner.b = along(origin, partner.dir, maxT);
      }
    }

    const priority = stylePriority(raw);
    const style = raw.style ?? 'zebra';
    const unmarked = Boolean(raw.unmarked);
    for (const span of merged) {
      candidates.push({
        line: [span.a, span.b],
        center: along(span.a, sub(span.b, span.a), 0.5),
        dir: span.dir,
        style,
        unmarked,
        priority,
      });
    }
  }

  // Deduplicate overlapping crossings by proximity + heading alignment, or intersecting splayed spans.
  const used = new Array<boolean>(candidates.length).fill(false);
  const out: ClippedCrossing[] = [];
  for (let i = 0; i < candidates.length; i++) {
    if (used[i]) continue;
    const cluster: Candidate[] = [candidates[i]];
    used[i] = true;
    for (let j = i + 1; j < candidates.length; j++) {
      if (used[j]) continue;
      const align = Math.abs(dot(candidates[j].dir, candidates[i].dir));
      const closeCenter = length(sub(candidates[j].center, candidates[i].center)) <= dedupeDistance && align > 0.8;
      const crossingFork = align > 0.5 && segmentsCloseOrCross(
        candidates[i].line[0], candidates[i].line[1], candidates[j].line[0], candidates[j].line[1], 2.5,
      );
      if (closeCenter || crossingFork) {
        cluster.push(candidates[j]);
        used[j] = true;
      }
    }
    if (cluster.some((c) => c.unmarked)) continue;
    cluster.sort((a, b) => (b.priority - a.priority) || (length(sub(b.line[1], b.line[0])) - length(sub(a.line[1], a.line[0]))));
    const best = cluster[0];
    let [p0, p1] = best.line;
    const pitch = options.zebraPitch;
    if (pitch && pitch > 0 && (best.style === 'zebra' || best.style === 'ladder' || best.style === 'marked')) {
      const spanLen = length(sub(p1, p0));
      const bars = Math.floor(spanLen / pitch + 0.5);
      if (bars >= 3) {
        const exact = (bars - 0.5) * pitch;
        if (exact <= spanLen && exact >= minCrossingLength) {
          p0 = along(best.center, best.dir, -exact / 2);
          p1 = along(best.center, best.dir, exact / 2);
        }
      }
    }
    out.push({ line: [p0, p1], style: best.style, center: best.center });
  }
  return out;
}
