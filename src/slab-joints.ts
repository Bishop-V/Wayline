import { along, length, push, sub } from './ground-geometry';
import type { Position } from './ground-geometry';
import type { LoweredKerb } from './lowered-kerbs';

export type SlabJoint = [Position, Position];

const dot = (a: Position, b: Position) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Position, b: Position) => a[0] * b[1] - a[1] * b[0];
const unit = (v: Position): Position | undefined => {
  const size = length(v);
  return size > 1e-9 ? [v[0] / size, v[1] / size] : undefined;
};

/**
 * Generates crisp, exact 2-point perpendicular concrete slab-joint segments along default and concrete sidewalks.
 * Drawing explicit 2-point hairlines avoids MapLibre WebGL's line-dasharray round-join pie-wedge artifacts
 * on wide curved sidewalks. Concrete expansion joints continue evenly across flat vehicular driveway decks,
 * while skipping driveway flare edges, pedestrian curb ramps, and tight bends.
 */
export function computeSlabJoints(
  curbLines: { line: Position[]; surface?: string }[],
  kerbs: LoweredKerb[],
  width: number,
): SlabJoint[] {
  const half = width / 2;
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
      // On vehicular driveway crossings, continue joints across the flat deck and skip only the flare transition.
      return s >= k.halfSpan - 0.35 && s <= k.wingSpan + 0.35;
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
    if (surface && surface !== 'concrete') continue;
    if (line.length < 2) continue;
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
}
