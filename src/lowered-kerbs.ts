import { along, length, nearest, push, segmentGrid, segmentsOf, sub } from './ground-geometry';
import type { Position, Segment, Street } from './ground-geometry';
import type { Corner } from './street-corners';

/** An explicitly mapped OpenStreetMap pedestrian kerb node (`kerb=lowered|flush`). */
export type ExplicitKerb = { point: Position; kerb: 'lowered' | 'flush'; tactile?: boolean };
/** A ground-level building footprint used to skip phantom driveways that run into buildings. */
export type BuildingPoly = { minX: number; minY: number; maxX: number; maxY: number; ring: Position[] };
/** A top-down flared concrete curb cut: center sunken apron, 2 shaded flared slope wings, and 2 outer flare lines. */
export type LoweredKerb = {
  apron: Position[];
  slopes: Position[][];
  wings: [Position, Position][];
  tactile?: Position[];
  center: Position;
  dir: Position;
  halfSpan: number;
  /** How far from `center` the kerb reaches along the sidewalk, its flares and any lean included. */
  wingSpan: number;
  /** The curb line it sits on, by its place in the list, and how far along that line. */
  on: { line: number; at: number };
  pedestrian?: boolean;
};

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Position, b: Position) => a[0] * b[1] - a[1] * b[0];
const unit = (v: Position): Position | undefined => {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
};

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

type PolyMeta = { line: Position[]; dists: number[]; total: number };

function buildPolyMeta(line: Position[]): PolyMeta {
  const dists: number[] = [0];
  for (let i = 1; i < line.length; i++) dists.push(dists[i - 1] + length(sub(line[i], line[i - 1])));
  return { line, dists, total: dists[dists.length - 1] };
}

function atDist(meta: PolyMeta, sRaw: number): Position {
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
}

function samplePoly(meta: PolyMeta, sRaw: number): { pt: Position; tangent: Position; smoothness: number } | undefined {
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
}

function serviceExtendsLandward(svcLine: Position[], hit: Position, landDir: Position, minReach: number): boolean {
  let maxProj = 0;
  for (const p of svcLine) {
    const proj = dot(sub(p, hit), landDir);
    if (proj > maxProj) maxProj = proj;
    if (maxProj >= minReach) return true;
  }
  return false;
}

/**
 * Builds a quad/polygon band following a sidewalk centerline between `frontOffset` (curb side) and `backOffset`
 * (landward side), with independent start/end along-sidewalk spans on each side so flared slope wings match cleanly.
 */
function buildQuad(
  meta: PolyMeta,
  f0Raw: number,
  f1Raw: number,
  b0Raw: number,
  b1Raw: number,
  frontOffset: number,
  backOffset: number,
  roadNormalAt: (pt: Position, tangent: Position) => Position,
): { ring: Position[]; leftEdge: [Position, Position]; rightEdge: [Position, Position] } | undefined {
  const f0 = Math.max(0, Math.min(meta.total, f0Raw));
  const f1 = Math.max(0, Math.min(meta.total, f1Raw));
  const b0 = Math.max(0, Math.min(meta.total, b0Raw));
  const b1 = Math.max(0, Math.min(meta.total, b1Raw));
  if (Math.abs(f1 - f0) < 0.08 && Math.abs(b1 - b0) < 0.08) return;

  const steps = Math.max(2, Math.min(6, Math.ceil(Math.max(Math.abs(f1 - f0), Math.abs(b1 - b0)) / 0.9)));
  const front: Position[] = [];
  const back: Position[] = [];
  for (let k = 0; k <= steps; k++) {
    const u = k / steps;
    const sf = samplePoly(meta, f0 + (f1 - f0) * u);
    const sb = samplePoly(meta, b0 + (b1 - b0) * u);
    if (!sf || !sb) return;
    front.push(along(sf.pt, roadNormalAt(sf.pt, sf.tangent), frontOffset));
    back.push(along(sb.pt, roadNormalAt(sb.pt, sb.tangent), backOffset));
  }
  return {
    ring: [...front, ...back.slice().reverse(), front[0]],
    leftEdge: [back[0], front[0]],
    rightEdge: [back[back.length - 1], front[front.length - 1]],
  };
}

/**
 * Computes realistic top-down lowered kerbs:
 * 1. Vehicular driveway/alley curb cuts — center darker sunken concrete apron matching the driveway width, flanked by
 *    2 shaded flared slope wings widening toward the street curb and 2 subtle outer flare score lines.
 * 2. Pedestrian curb ramps — ONLY where OpenStreetMap explicitly maps `kerb=lowered|flush`.
 */
export function computeLoweredKerbs(
  allStreets: Street[],
  allCorners: Corner[],
  curbLines: { line: Position[] }[],
  width: number,
  explicitKerbs: ExplicitKerb[] = [],
  buildings: BuildingPoly[] = [],
): LoweredKerb[] {
  const streets = allStreets.filter((s) => !s.service);
  const serviceStreets = allStreets.filter((s) => s.service);
  const corners = allCorners.filter((c) => !c.service);
  const half = width / 2;
  const out: LoweredKerb[] = [];
  if (!curbLines.length) return out;

  const seen = (pt: Position) => out.some((k) => length(sub(k.center, pt)) < 2.0);
  const maxStreetHalf = Math.max(0, ...streets.map((s) => s.width / 2));
  const streetSegs = segmentsOf(streets);
  const nearStreets = segmentGrid(streetSegs, maxStreetHalf + half + 2);

  // Spatial grid for non-service corners so driveway cuts don't spawn inside rounded corners.
  const cCell = 40;
  const cGrid = new Map<string, Corner[]>();
  for (const corner of corners) {
    const r = corner.radius + 4;
    for (let x = Math.floor((corner.centre[0] - r) / cCell); x <= Math.floor((corner.centre[0] + r) / cCell); x++) {
      for (let y = Math.floor((corner.centre[1] - r) / cCell); y <= Math.floor((corner.centre[1] + r) / cCell); y++) {
        push(cGrid, `${x},${y}`, corner);
      }
    }
  }
  const onCornerArc = (point: Position, heading: Position): boolean => {
    const list = cGrid.get(`${Math.floor(point[0] / cCell)},${Math.floor(point[1] / cCell)}`);
    if (!list) return false;
    for (const corner of list) {
      const outVec = sub(point, corner.centre);
      const dist = length(outVec);
      const swRadius = corner.radius - half + 0.35;
      if (swRadius <= 0.1 || dist < 0.01 || Math.abs(dist - swRadius) > 0.45) continue;
      const radial: Position = [outVec[0] / dist, outVec[1] / dist];
      if (Math.abs(dot(heading, radial)) > 0.42) continue;
      const full = Math.PI * 2;
      const turn = ((Math.atan2(outVec[1], outVec[0]) - corner.from) * Math.sign(corner.sweep) % full + full) % full;
      if (turn <= Math.abs(corner.sweep) + 0.12) return true;
    }
    return false;
  };

  // Spatial grid for building footprints so phantom driveways entering buildings are skipped.
  const bCell = 40;
  const bGrid = new Map<string, BuildingPoly[]>();
  for (const b of buildings) {
    for (let x = Math.floor(b.minX / bCell); x <= Math.floor(b.maxX / bCell); x++) {
      for (let y = Math.floor(b.minY / bCell); y <= Math.floor(b.maxY / bCell); y++) {
        push(bGrid, `${x},${y}`, b);
      }
    }
  }
  const pointInBuilding = (pt: Position): boolean => {
    const list = bGrid.get(`${Math.floor(pt[0] / bCell)},${Math.floor(pt[1] / bCell)}`);
    return Boolean(list?.some((b) =>
      pt[0] >= b.minX && pt[0] <= b.maxX && pt[1] >= b.minY && pt[1] <= b.maxY && pointInRing(pt, b.ring)));
  };

  const roadNormalAt = (pt: Position, tangent: Position): Position => {
    const normal: Position = [-tangent[1], tangent[0]];
    let bestDist = Infinity;
    let bestDir: Position | undefined;
    for (const sSeg of nearStreets(pt)) {
      const { t: st, distance } = nearest(pt, sSeg);
      if (distance < bestDist) {
        bestDist = distance;
        const onRoad = along(sSeg.a, sub(sSeg.b, sSeg.a), st);
        bestDir = unit(sub(onRoad, pt));
      }
    }
    if (!bestDir) return normal;
    return dot(bestDir, normal) >= 0 ? normal : [-normal[0], -normal[1]];
  };

  const polyMeta = curbLines.map(({ line }) => buildPolyMeta(line));

  // 1. Vehicular lowered kerbs: center sunken concrete deck + 2 shaded flared slope wings + 2 outer flare lines.
  if (serviceStreets.length) {
    const maxSvcHalf = Math.max(0, ...serviceStreets.map((s) => s.width / 2));
    const nearService = segmentGrid(segmentsOf(serviceStreets), maxSvcHalf + half + 2);
    const frontFlare = 0.75;

    for (const [index, meta] of polyMeta.entries()) {
      if (meta.total < 3.0) continue;
      const { line, dists } = meta;
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1];
        const b = line[i];
        const span = sub(b, a);
        const segLen = length(span);
        const dir = unit(span);
        if (!dir || segLen < 0.05) continue;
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

            if (onCornerArc(hit, dir)) continue;
            const sCenter = dists[i - 1] + tClamped * segLen;
            const sample = samplePoly(meta, sCenter);
            if (!sample || sample.smoothness < 0.88) continue;

            const roadDir = roadNormalAt(hit, sample.tangent);
            const landDir: Position = [-roadDir[0], -roadDir[1]];
            if (!serviceExtendsLandward(svc.line, hit, landDir, half + 2.5)) continue;
            if (pointInBuilding(along(hit, landDir, half + 2.2))) continue;

            const halfSpan = Math.min(svc.width / (2 * sinA), 4.8);
            // A driveway that meets the sidewalk at an angle crosses it at that angle, so the sides of the lowered part
            // carry on the driveway's own edges. The lean is how far they shift from the middle of the sidewalk to its edge.
            const lean = half * dot(svcDir, sample.tangent) / dot(svcDir, roadDir);
            const wingSpan = halfSpan + frontFlare + Math.abs(lean);
            const [front, back] = [sCenter + lean, sCenter - lean];
            if (out.some((k) => length(sub(k.center, hit)) < k.halfSpan + halfSpan + 2 * frontFlare + 0.5)) continue;

            const frontEdge = half;
            const backEdge = -half;
            const apron = buildQuad(
              meta, front - halfSpan, front + halfSpan, back - halfSpan, back + halfSpan, frontEdge, backEdge, roadNormalAt,
            );
            const leftSlope = buildQuad(
              meta, front - halfSpan - frontFlare, front - halfSpan, back - halfSpan, back - halfSpan,
              frontEdge, backEdge, roadNormalAt,
            );
            const rightSlope = buildQuad(
              meta, front + halfSpan, front + halfSpan + frontFlare, back + halfSpan, back + halfSpan,
              frontEdge, backEdge, roadNormalAt,
            );
            if (!apron) continue;
            const slopes: Position[][] = [];
            const wings: [Position, Position][] = [];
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
              on: { line: index, at: sCenter },
            });
          }
        }
      }
    }
  }

  // 2. Pedestrian curb ramps ONLY where OpenStreetMap explicitly defines `kerb=lowered|flush`.
  if (explicitKerbs.length) {
    const swSegs = segmentsOf(curbLines.map((c) => ({ line: c.line, width: 0 })));
    const nearSw = segmentGrid(swSegs, half + 2.2);
    const backHalf = 0.55;
    const frontHalf = 0.85;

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
      if (!sample || sample.smoothness < 0.72) continue;

      const frontEdge = half;
      const backEdge = frontEdge - Math.min(1.1, width * 0.45);
      const apron = buildQuad(
        meta, sCenter - backHalf, sCenter + backHalf, sCenter - backHalf, sCenter + backHalf,
        frontEdge, backEdge, roadNormalAt,
      );
      const leftSlope = buildQuad(
        meta, sCenter - frontHalf, sCenter - backHalf, sCenter - backHalf, sCenter - backHalf,
        frontEdge, backEdge, roadNormalAt,
      );
      const rightSlope = buildQuad(
        meta, sCenter + backHalf, sCenter + frontHalf, sCenter + backHalf, sCenter + backHalf,
        frontEdge, backEdge, roadNormalAt,
      );
      if (!apron) continue;
      const slopes: Position[][] = [];
      const wings: [Position, Position][] = [];
      if (leftSlope) { slopes.push(leftSlope.ring); wings.push(leftSlope.leftEdge); }
      if (rightSlope) { slopes.push(rightSlope.ring); wings.push(rightSlope.rightEdge); }
      const tactile = ek.tactile
        ? buildQuad(
          meta, sCenter - backHalf, sCenter + backHalf, sCenter - backHalf, sCenter + backHalf,
          frontEdge - 0.12, frontEdge - 0.37, roadNormalAt,
        )?.ring
        : undefined;
      out.push({
        apron: apron.ring,
        slopes,
        wings,
        ...(tactile ? { tactile } : {}),
        center: best.pt,
        dir: sample.tangent,
        halfSpan: backHalf,
        wingSpan: frontHalf,
        on: { line: best.seg.street, at: sCenter },
        pedestrian: true,
      });
    }
  }

  return out;
}
