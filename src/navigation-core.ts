// Turn-by-turn logic with no DOM, so it can be tested in Node and mirrored by the native apps.
// Routes use the OSRM response shape that Valhalla returns with `format: "osrm"`, `banner_instructions`
// and `voice_instructions`. Ferrostar parses the same shape on Android and iOS.

export type LonLat = [number, number];

export type OsrmManeuver = {
  type: string;
  modifier?: string;
  location: LonLat;
  bearing_before?: number;
  bearing_after?: number;
  instruction?: string;
  exit?: number;
};
export type OsrmVoiceInstruction = { distanceAlongGeometry: number; announcement: string; ssmlAnnouncement?: string };
/** One part of a banner. Those of type `lane` are the road's lanes before the turn, from left to right. */
export type OsrmBannerComponent = { type: string; text?: string; directions?: string[]; active?: boolean; active_direction?: string };
export type OsrmBannerText = { text: string; type?: string; modifier?: string; degrees?: number; components?: OsrmBannerComponent[] };
/** The posted limit on one stretch of a leg. `none` is a road without a limit, `unknown` one nobody has tagged. */
export type OsrmMaxSpeed = { speed?: number; unit?: string; none?: boolean; unknown?: boolean };
export type OsrmBannerInstruction = {
  distanceAlongGeometry: number;
  primary: OsrmBannerText;
  secondary?: OsrmBannerText | null;
  sub?: OsrmBannerText | null;
};
export type OsrmStep = {
  geometry: string;
  maneuver: OsrmManeuver;
  name?: string;
  ref?: string;
  mode?: string;
  distance: number;
  duration: number;
  voiceInstructions?: OsrmVoiceInstruction[];
  bannerInstructions?: OsrmBannerInstruction[];
  /** How this country writes speeds (`km/h` or `mph`) and shapes its signs (`vienna`, round, or `mutcd`, square). */
  speedLimitUnit?: string;
  speedLimitSign?: string;
};
export type OsrmLeg = {
  steps: OsrmStep[];
  distance: number;
  duration: number;
  summary?: string;
  /** One limit for each segment between the leg's points. */
  annotation?: { maxspeed?: OsrmMaxSpeed[] };
};
export type OsrmRoute = { geometry?: string; distance: number; duration: number; legs: OsrmLeg[] };

export type NavStep = {
  step: OsrmStep;
  leg: number;
  points: LonLat[];
  /** Distance from the step's first point to each of its points, in metres. */
  offsets: number[];
  /** Distance along the whole trip where this step starts, in metres. */
  start: number;
  length: number;
  /** The posted limit on each segment between the step's points, when the route has them. */
  limits?: OsrmMaxSpeed[];
};
export type NavTrip = { steps: NavStep[]; length: number; duration: number; points: LonLat[] };

export type NavPosition = {
  /** Distance travelled along the trip, in metres. */
  along: number;
  /** Distance from the fix to the route line, in metres. */
  offRoute: number;
  stepIndex: number;
  snapped: LonLat;
  /** Direction of the route line at the snapped point, in degrees clockwise from north. */
  bearing: number;
};

export type NavInstruction = {
  type: string;
  modifier?: string;
  text: string;
  then?: string;
};

export type NavProgress = NavPosition & {
  distanceToManeuver: number;
  remainingDistance: number;
  remainingDuration: number;
  instruction: NavInstruction;
  arrived: boolean;
};

const earthRadius = 6_371_008.8;
const radians = Math.PI / 180;

export function distance([lon1, lat1]: LonLat, [lon2, lat2]: LonLat) {
  const dLat = (lat2 - lat1) * radians;
  const dLon = (lon2 - lon1) * radians;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearing([lon1, lat1]: LonLat, [lon2, lat2]: LonLat) {
  const y = Math.sin((lon2 - lon1) * radians) * Math.cos(lat2 * radians);
  const x = Math.cos(lat1 * radians) * Math.sin(lat2 * radians)
    - Math.sin(lat1 * radians) * Math.cos(lat2 * radians) * Math.cos((lon2 - lon1) * radians);
  return (Math.atan2(y, x) / radians + 360) % 360;
}

export function decodePolyline(encoded: string, precision = 6): LonLat[] {
  const factor = 10 ** precision;
  const points: LonLat[] = [];
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      if (index >= encoded.length) throw new Error('Unexpected route geometry');
      byte = encoded.charCodeAt(index++) - 63;
      result += (byte & 0x1f) * 2 ** shift;
      shift += 5;
    } while (byte >= 0x20);
    return result % 2 ? -(result + 1) / 2 : result / 2;
  };
  while (index < encoded.length) {
    lat += next();
    lon += next();
    points.push([lon / factor, lat / factor]);
  }
  return points;
}

export function encodePolyline(points: LonLat[], precision = 6) {
  const factor = 10 ** precision;
  let output = '';
  let lastLat = 0;
  let lastLon = 0;
  const write = (value: number) => {
    let rest = value < 0 ? -value * 2 - 1 : value * 2;
    while (rest >= 0x20) {
      output += String.fromCharCode((0x20 | (rest & 0x1f)) + 63);
      rest = Math.floor(rest / 32);
    }
    output += String.fromCharCode(rest + 63);
  };
  for (const [lon, lat] of points) {
    const y = Math.round(lat * factor);
    const x = Math.round(lon * factor);
    write(y - lastLat);
    write(x - lastLon);
    lastLat = y;
    lastLon = x;
  }
  return output;
}

/** Shares a leg's limits out to its steps. A list that doesn't match the leg's segments is left out, not guessed at. */
function addLimits(steps: NavStep[], limits: OsrmMaxSpeed[] | undefined) {
  const moving = steps.filter(({ step }) => step.maneuver.type !== 'arrive');
  if (!limits || limits.length !== moving.reduce((sum, { points }) => sum + points.length - 1, 0)) return;
  let first = 0;
  for (const step of moving) {
    step.limits = limits.slice(first, first + step.points.length - 1);
    first += step.limits.length;
  }
}

export function createTrip(route: OsrmRoute): NavTrip {
  const steps: NavStep[] = [];
  const points: LonLat[] = [];
  let start = 0;
  route.legs.forEach((leg, legIndex) => {
    const firstStep = steps.length;
    for (const step of leg.steps) {
      const stepPoints = decodePolyline(step.geometry);
      if (!stepPoints.length) stepPoints.push(step.maneuver.location);
      const offsets = [0];
      for (let index = 1; index < stepPoints.length; index++) {
        offsets.push(offsets[index - 1] + distance(stepPoints[index - 1], stepPoints[index]));
      }
      const length = offsets.at(-1)!;
      steps.push({ step, leg: legIndex, points: stepPoints, offsets, start, length });
      for (const point of stepPoints) {
        const last = points.at(-1);
        if (!last || last[0] !== point[0] || last[1] !== point[1]) points.push(point);
      }
      start += length;
    }
    addLimits(steps.slice(firstStep), leg.annotation?.maxspeed);
  });
  return { steps, length: start, duration: route.duration, points };
}

// Project onto a segment in a local metric frame. Accurate enough at street scale.
function project(point: LonLat, a: LonLat, b: LonLat) {
  const scale = Math.cos(point[1] * radians);
  const ax = (a[0] - point[0]) * scale;
  const ay = a[1] - point[1];
  const bx = (b[0] - point[0]) * scale;
  const by = b[1] - point[1];
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  const t = lengthSquared ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / lengthSquared)) : 0;
  const snapped: LonLat = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  return { t, snapped, distance: distance(point, snapped) };
}

/**
 * Snap a location fix to the trip. Prefers the closest point at or after the previous position,
 * so a route that doubles back on itself does not jump ahead or behind.
 */
export function locate(trip: NavTrip, point: LonLat, previousAlong = 0): NavPosition {
  let best: NavPosition | undefined;
  let bestScore = Infinity;
  trip.steps.forEach((navStep, stepIndex) => {
    if (navStep.start + navStep.length < previousAlong - 30) return;
    const { points, offsets } = navStep;
    for (let index = 1; index < points.length; index++) {
      const segment = project(point, points[index - 1], points[index]);
      const along = navStep.start + offsets[index - 1] + (offsets[index] - offsets[index - 1]) * segment.t;
      // Penalise jumping far ahead of the last known position.
      const score = segment.distance + Math.max(0, along - previousAlong - 400) * 0.25;
      if (score < bestScore) {
        bestScore = score;
        best = {
          along, offRoute: segment.distance, stepIndex, snapped: segment.snapped,
          bearing: bearing(points[index - 1], points[index]),
        };
      }
    }
  });
  if (best) return best;
  const last = trip.steps.length - 1;
  const end = trip.points.at(-1) ?? point;
  return { along: trip.length, offRoute: distance(point, end), stepIndex: Math.max(0, last), snapped: end, bearing: 0 };
}

const modifierWords: Record<string, string> = {
  left: 'Turn left', right: 'Turn right', 'slight left': 'Bear left', 'slight right': 'Bear right',
  'sharp left': 'Turn sharp left', 'sharp right': 'Turn sharp right', uturn: 'Make a U-turn', straight: 'Continue straight',
};

function fallbackText(step: OsrmStep) {
  if (step.maneuver.instruction) return step.maneuver.instruction.replace(/\.$/, '');
  if (step.maneuver.type === 'arrive') return 'Arrive at your destination';
  const action = modifierWords[step.maneuver.modifier ?? ''] ?? 'Continue';
  return step.name ? action + ' onto ' + step.name : action;
}

/** The step whose maneuver comes next once the traveller is in `stepIndex`. */
function upcoming(trip: NavTrip, stepIndex: number) {
  return trip.steps[Math.min(stepIndex + 1, trip.steps.length - 1)];
}

export function instructionFor(trip: NavTrip, stepIndex: number, distanceToManeuver: number): NavInstruction {
  const current = trip.steps[stepIndex];
  const next = upcoming(trip, stepIndex);
  const banners = current?.step.bannerInstructions ?? [];
  // Banners are listed farthest first; the active one is the closest whose trigger we have passed.
  const banner = [...banners].sort((a, b) => a.distanceAlongGeometry - b.distanceAlongGeometry)
    .find((item) => distanceToManeuver <= item.distanceAlongGeometry + 1) ?? banners[0];
  const afterNext = trip.steps[stepIndex + 2];
  const then = afterNext && next.length < 150 && next !== current ? fallbackText(afterNext.step) : undefined;
  if (banner) {
    return {
      type: banner.primary.type ?? next.step.maneuver.type,
      modifier: banner.primary.modifier ?? next.step.maneuver.modifier,
      text: banner.primary.text || fallbackText(next.step),
      then: banner.sub?.text || then,
    };
  }
  return { type: next.step.maneuver.type, modifier: next.step.maneuver.modifier, text: fallbackText(next.step), then };
}

export function progressAt(trip: NavTrip, position: NavPosition): NavProgress {
  const current = trip.steps[position.stepIndex];
  const distanceToManeuver = Math.max(0, current.start + current.length - position.along);
  const remainingDistance = Math.max(0, trip.length - position.along);
  const stepShare = current.length ? distanceToManeuver / current.length : 0;
  let remainingDuration = current.step.duration * stepShare;
  for (const later of trip.steps.slice(position.stepIndex + 1)) remainingDuration += later.step.duration;
  return {
    ...position,
    distanceToManeuver,
    remainingDistance,
    remainingDuration,
    instruction: instructionFor(trip, position.stepIndex, distanceToManeuver),
    arrived: remainingDistance <= 25,
  };
}

/** Keeps track of which spoken instructions have been read out. */
export class VoiceQueue {
  private spoken = new Set<string>();

  /** Returns the announcement due at this point, if any, and marks older ones in the same step as spoken. */
  due(trip: NavTrip, stepIndex: number, distanceToManeuver: number) {
    const instructions = trip.steps[stepIndex]?.step.voiceInstructions ?? [];
    const passed = instructions
      .map((instruction, index) => ({ instruction, key: stepIndex + ':' + index }))
      .filter(({ instruction }) => distanceToManeuver <= instruction.distanceAlongGeometry + 1)
      .sort((a, b) => a.instruction.distanceAlongGeometry - b.instruction.distanceAlongGeometry);
    const nearest = passed[0];
    if (!nearest || this.spoken.has(nearest.key)) return;
    for (const { key } of passed) this.spoken.add(key);
    return nearest.instruction;
  }
}

export type OffRouteCheck = { offRoute: boolean; strikes: number };

/** Off route after three fixes in a row beyond the threshold, allowing for the fix's accuracy. */
export function offRouteCheck(previous: number, offRouteMetres: number, accuracy: number, threshold: number): OffRouteCheck {
  const limit = threshold + Math.min(accuracy, 60);
  const strikes = offRouteMetres > limit ? previous + 1 : 0;
  return { strikes, offRoute: strikes >= 3 };
}

/** Points along the trip, `metresPerTick` apart, for simulating a journey. */
export function* simulate(trip: NavTrip, metresPerTick: number): Generator<{ point: LonLat; bearing: number }> {
  const { points } = trip;
  if (points.length < 2) {
    if (points[0]) yield { point: points[0], bearing: 0 };
    return;
  }
  let index = 1;
  let travelled = 0;
  let segmentStart = 0;
  let segmentLength = distance(points[0], points[1]);
  for (;;) {
    while (travelled > segmentStart + segmentLength && index < points.length - 1) {
      segmentStart += segmentLength;
      index++;
      segmentLength = distance(points[index - 1], points[index]);
    }
    const from = points[index - 1];
    const to = points[index];
    const t = segmentLength ? Math.min(1, (travelled - segmentStart) / segmentLength) : 1;
    yield { point: [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t], bearing: bearing(from, to) };
    if (index === points.length - 1 && t >= 1) return;
    travelled += metresPerTick;
  }
}

export function formatSpokenDistance(metres: number) {
  if (metres >= 1000) return (Math.round(metres / 100) / 10).toFixed(1).replace(/\.0$/, '') + ' km';
  if (metres >= 100) return Math.round(metres / 50) * 50 + ' m';
  return Math.max(5, Math.round(metres / 10) * 10) + ' m';
}
