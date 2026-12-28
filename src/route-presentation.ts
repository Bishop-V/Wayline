import { formatDistanceValue } from './distance-units';
import { decodePolyline } from './navigation-core';
import { hasRouteElevation, routeDistance, walkingDuration } from './motis';
import type { Journey, Mode, Step } from './motis';
import { notesEnabled } from './osm-api';
import type { RenderTime, TimeZones } from './trip-clock';
import { action, element, externalLink, icon, iconAction, websiteUrl } from './ui';


const minutes = (seconds: number) => Math.max(1, Math.round(seconds / 60)) + ' min';
export const formatDistance = (metres: number) => formatDistanceValue(metres);
const legName: Record<string, string> = { WALK: 'Walk', BIKE: 'Cycle', CAR: 'Drive', TRAM: 'Light rail', BUS: 'Bus', RAIL: 'Train' };

const modeIcon: Record<string, string> = {
  WALK: 'footprints', BIKE: 'bike', CAR: 'car-front', TRANSIT: 'tram-front', TRAM: 'tram-front', BUS: 'bus-front',
};
const legIcon = (mode: string) => modeIcon[mode] ?? 'train-front';
const routeChoiceDistance = (journey: Journey) => formatDistance(routeDistance(journey));

function routeName(journey: Journey, currentMode: Mode) {
  const streets = new Map<string, number>();
  for (const leg of journey.legs) {
    for (const step of leg.steps ?? []) {
      const name = step.streetName?.trim();
      if (name) streets.set(name, (streets.get(name) ?? 0) + step.distance);
    }
  }
  const street = [...streets].sort((a, b) => b[1] - a[1])[0]?.[0];
  return street ? 'Via ' + street : (legName[currentMode] ?? currentMode) + ' route';
}

function routeLegSequence(journey: Journey) {
  const line = element('span', 'journey-sequence');
  for (const leg of journey.legs) {
    if (line.children.length) line.append(icon('chevron-right'));
    const part = element('span');
    part.append(icon(legIcon(leg.mode)), element('span',
      leg.routeShortName ? 'journey-service' : 'sr-only', leg.routeShortName || legName[leg.mode] || leg.mode));
    line.append(part);
  }
  return line;
}

/** The zones a trip starts and ends in, so a trip that crosses zones shows both clocks. */
const tripZones = ({ legs }: Journey): TimeZones => [legs[0]?.from.timeZone, legs.at(-1)?.to.timeZone];

function routeSummary(journey: Journey, currentMode: Mode, scheduled: boolean, routeTime: RenderTime) {
  const summary = element('span', 'journey-summary');
  if (currentMode === 'TRANSIT') {
    summary.append(routeTime(journey.startTime, journey.endTime, '', tripZones(journey)));
    summary.append(routeLegSequence(journey));
  } else {
    summary.append(element('strong', '', routeName(journey, currentMode)));
    if (scheduled) summary.append(routeTime(journey.startTime, journey.endTime));
  }
  return summary;
}

type JourneyCardOptions = {
  currentMode: Mode;
  scheduled: boolean;
  number: number;
  routeTime: RenderTime;
  choose: (showDetails: boolean) => void;
  /** Starts turn-by-turn guidance, when this route supports it. */
  start?: () => void;
};

export function createJourneyCard(journey: Journey, { currentMode, scheduled, number, routeTime, choose, start }: JourneyCardOptions) {
  const card = element('li', 'journey-card');
  const button = element('button', 'journey');
  button.type = 'button';
  const label = element('span', 'sr-only', 'Route ' + number + '. ');
  const metric = element('span', 'journey-metric');
  metric.append(element('strong', '', minutes(journey.duration)));
  if (currentMode !== 'TRANSIT') metric.append(element('span', '', routeChoiceDistance(journey)));
  button.append(label, icon(legIcon(currentMode)), routeSummary(journey, currentMode, scheduled, routeTime), metric);
  button.addEventListener('click', () => choose(false));
  const preview = element('div', 'journey-preview');
  if (currentMode === 'TRANSIT') {
    const firstRide = journey.legs.find((leg) => leg.mode !== 'WALK');
    if (firstRide) {
      const departure = element('p', 'muted');
      departure.append(routeTime(firstRide.startTime, undefined, '', [firstRide.from.timeZone]), ' from ' + firstRide.from.name);
      preview.append(departure);
    }
    const walk = walkingDuration(journey);
    if (walk) preview.append(element('p', 'muted', minutes(walk) + ' walking'));
  }
  if (start) preview.append(action('Start', 'navigation', start, 'journey-action journey-start'));
  preview.append(action('Details', 'corner-up-right', () => choose(true), 'journey-action'));
  card.append(button, preview);
  return { card, button, preview };
}

function mergeRouteSteps(steps: Step[]) {
  const merged: Step[] = [];
  for (const step of steps) {
    const previous = merged.at(-1);
    if (previous && step.relativeDirection === 'CONTINUE' && !step.instruction && previous.streetName === step.streetName) {
      previous.distance += step.distance;
    } else {
      merged.push({ ...step });
    }
  }
  return merged;
}

/** The flag beside a step whose directions can be reported as wrong. */
function reportButton(point: [number, number], instruction: string, mode: Mode) {
  return iconAction('flag', 'Report this turn: ' + instruction, () => {
    void import('./report-turn').then(({ reportTurn }) => reportTurn({ point, instruction, mode }));
  }, 'step-report', 'Report this turn');
}

/** Says which exit to leave the last station by, once the map details around it have loaded. */
async function addStationExit(item: HTMLElement, { legs }: Journey) {
  const [{ exitWords, walksFromStation }, { mapDetailsAround }] = await Promise.all([
    import('./station-exit'), import('./map-details'),
  ]);
  if (!walksFromStation(legs)) return;
  const { points, precision } = legs.at(-1)!.legGeometry;
  const walk = decodePolyline(points, precision);
  if (!walk.length) return;
  const [lon, lat] = walk[0];
  const { features } = await mapDetailsAround([lon - 0.006, lat - 0.004, lon + 0.006, lat + 0.004]);
  const words = exitWords(walk, features.flatMap(({ geometry, properties }) =>
    geometry.type === 'Point' && properties.detail === 'station_exit'
      ? [{ ...properties, point: geometry.coordinates as [number, number] }] : []));
  if (words) item.append(element('p', 'route-station-exit', words));
}

type JourneyDetailOptions = {
  currentMode: Mode;
  scheduled: boolean;
  origin: string;
  destination: string;
  routeTime: RenderTime;
  back: () => void;
  download: () => void;
  share?: (button: HTMLButtonElement) => void;
  start?: () => void;
};

export function renderJourneyDetail(container: HTMLElement, journey: Journey, {
  currentMode, scheduled, origin, destination, routeTime, back, download, share, start,
}: JourneyDetailOptions) {
  const title = element('header', 'journey-detail-header');
  const backButton = iconAction('arrow-left', 'Back to route choices', back, 'icon-button');
  const endpointsLabel = element('div', 'journey-endpoints');
  endpointsLabel.append(element('span', '', 'From ' + origin),
    element('strong', '', 'To ' + destination));
  title.append(backButton, endpointsLabel);
  const overview = element('section', 'journey-overview');
  overview.append(routeSummary(journey, currentMode, scheduled, routeTime), element('strong', 'journey-duration', minutes(journey.duration)));
  if (currentMode !== 'TRANSIT') overview.append(element('span', 'muted', routeChoiceDistance(journey)));
  if (start) overview.append(action('Start', 'navigation', start, 'journey-export journey-start'));
  if (share) {
    const copyLink = share;
    const shareButton: HTMLButtonElement = action('Share', 'share-2', () => copyLink(shareButton), 'journey-export');
    overview.append(shareButton);
  }
  overview.append(action('Download GPX', 'download', download, 'journey-export'));
  const list = element('ol', 'route-legs');
  const addPoint = (label: string, datetime: string, kind = '', zone?: string) => {
    const point = element('li', 'route-timeline-point ' + kind);
    if (datetime) point.append(routeTime(datetime, undefined, '', [zone]));
    point.append(element('strong', '', label));
    list.append(point);
  };
  const [startZone, endZone] = tripZones(journey);
  addPoint(origin, journey.startTime, 'route-timeline-start', startZone ?? undefined);
  journey.legs.forEach((leg, index) => {
    const item = element('li', 'route-leg');
    const transit = leg.mode !== 'WALK' && currentMode === 'TRANSIT';
    item.classList.toggle('route-leg-transit', transit);
    const headline = element('div', 'route-leg-title');
    headline.append(icon(legIcon(leg.mode)));
    if (leg.routeShortName) headline.append(element('span', 'journey-service', leg.routeShortName));
    headline.append(element('strong', '', leg.headsign || legName[leg.mode] || leg.mode));
    item.append(headline);
    const meta = [minutes(leg.duration)];
    if (leg.distance) meta.push(formatDistance(leg.distance));
    if (transit && leg.from.stopCode) meta.push('Stop ' + leg.from.stopCode);
    if (transit) meta.push((leg.intermediateStops?.length ?? 0) + 1 + ' stops');
    if (leg.steps?.length || leg.intermediateStops?.length) {
      const details = element('details', 'route-leg-more');
      if (!transit) details.open = true;
      details.append(element('summary', '', meta.join(' · ')));
      if (leg.steps?.length) {
        const steps = element('ol', 'steps');
        for (const step of mergeRouteSteps(leg.steps)) {
          let direction = step.instruction ?? step.relativeDirection.toLowerCase().replaceAll('_', ' ');
          if (step.streetName && !step.instruction) direction += (direction === 'continue' ? ' on ' : ' onto ') + step.streetName;
          const item = element('li', '', direction + (step.distance ? ' · ' + formatDistance(step.distance) : ''));
          if (step.turnAt && step.instruction && notesEnabled) item.append(reportButton(step.turnAt, step.instruction, currentMode));
          steps.append(item);
        }
        details.append(steps);
      }
      if (leg.intermediateStops?.length) {
        const stops = element('ol', 'route-service-stops');
        for (const stop of leg.intermediateStops) {
          const row = element('li');
          const when = stop.departure ?? stop.arrival;
          if (when) row.append(routeTime(when, undefined, '', [stop.timeZone]));
          row.append(element('span', '', stop.name));
          stops.append(row);
        }
        details.append(stops);
      }
      item.append(details);
    } else item.append(element('p', 'muted', meta.join(' · ')));
    if (transit && leg.agencyName) {
      const service = element('p', 'muted');
      const href = websiteUrl(leg.agencyUrl);
      if (href) service.append(externalLink(leg.agencyName, href.href));
      else service.textContent = leg.agencyName;
      const fares = websiteUrl(leg.agencyFareUrl);
      if (fares) service.append(' · ', externalLink('Fare information', fares.href));
      item.append(service);
    }
    list.append(item);
    if (currentMode === 'TRANSIT' && index === journey.legs.length - 1) void addStationExit(item, journey);
    const stop = journey.stops?.find((stop) => stop.afterLeg === index + 1);
    const next = journey.legs[index + 1];
    if (stop) addPoint(stop.name, leg.endTime);
    else if (currentMode === 'TRANSIT' && next) {
      addPoint(leg.to.name, leg.endTime, '', leg.to.timeZone);
      if (next.from.name !== leg.to.name) addPoint(next.from.name, next.startTime, '', next.from.timeZone);
    }
  });
  addPoint(destination, journey.endTime, 'route-timeline-end', endZone ?? undefined);
  container.replaceChildren(title, overview, list);
  if (currentMode === 'TRANSIT') container.append(transitCredit([journey]) ?? element('p', 'journey-attribution muted', 'Scheduled times from the transit feed.'));
}

/** Transitous asks apps to link to its data sources wherever its trips appear. */
export function transitCredit(journeys: Journey[]) {
  if (!journeys.some((journey) => journey.source === 'transitous')) return;
  return transitousCredit('Trips planned with ');
}

export function transitousCredit(lead: string) {
  const credit = element('p', 'journey-attribution muted');
  credit.append(lead, externalLink('Transitous', 'https://transitous.org/'),
    ' using ', externalLink('open transit data', 'https://transitous.org/sources/'), '.');
  return credit;
}

export function renderCyclingElevation(container: HTMLElement, journey: Journey) {
  container.replaceChildren();
  if (!hasRouteElevation(journey)) return;
  const steps = journey.legs.flatMap((leg) => leg.steps ?? []);
  const samples = [{ metres: 0, height: 0 }];
  let ascent = 0;
  let descent = 0;
  for (const step of steps) {
    ascent += step.elevationUp ?? 0;
    descent += step.elevationDown ?? 0;
    samples.push({ metres: samples.at(-1)!.metres + step.distance, height: ascent - descent });
  }
  const label = 'Elevation · ' + Math.round(ascent) + ' m up · ' + Math.round(descent) + ' m down';
  const canvas = element('canvas');
  canvas.width = 640;
  canvas.height = 106;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', label);
  const context = canvas.getContext('2d');
  if (!context) return;
  const heights = samples.map((sample) => sample.height);
  const min = Math.min(...heights);
  const span = Math.max(1, Math.max(...heights) - min);
  const length = Math.max(1, samples.at(-1)!.metres);
  context.strokeStyle = getComputedStyle(document.documentElement).getPropertyValue('--detail-icon').trim();
  context.lineWidth = 4;
  context.beginPath();
  samples.forEach(({ metres, height }, index) => {
    const x = 6 + 628 * metres / length;
    const y = 98 - 90 * (height - min) / span;
    if (index) context.lineTo(x, y);
    else context.moveTo(x, y);
  });
  context.stroke();
  container.append(element('p', 'muted', label), canvas);
  const credit = element('small', 'muted');
  credit.append(externalLink('Mapzen terrain data', 'https://registry.opendata.aws/terrain-tiles/'),
    ' · Contains information licensed under the Open Government Licence – Canada.');
  container.append(credit);
}
