import {
  bestWalkTarget, fetchArrivalGuidance, hasArrivalData, nearArrival,
} from './arrival';
import type { ArrivalGuidance } from './arrival';
import { formatRoundedDistance } from './distance-units';
import { readAlertsOff } from './drive-alert-settings';
import { alertWords, DriveAlerts } from './drive-alerts';
import { driveStatus, laneAdvice, laneDrawing, LaneVoice } from './drive-guidance';
import type { DriveStatus, Lane } from './drive-guidance';
import { landmarkTurn, landmarkWords, turnLandmark, withLandmark } from './landmarks';
import type { Landmark } from './landmarks';
import { mapDetailsAround } from './map-details';
import type { MapView } from './map-renderer';
import type { Journey } from './motis';
import {
  createTrip, distance, locate, offRouteCheck, progressAt, simulate, VoiceQueue,
} from './navigation-core';
import type { LonLat, NavInstruction, NavTrip, OsrmRoute } from './navigation-core';
import { simulationSpeed } from './navigation-start';
import { notesEnabled } from './osm-api';
import { onParkingChange, readParking, saveParkingHere } from './parking';
import type { Place } from './places';
import { showMapStatus } from './region';
import { followRoadAlerts } from './road-alerts';
import { createRouteSearchPanel } from './route-search';
import { nearestTurn, saveTurn, turnsAround } from './turn-reports';
import type { Turn } from './turn-reports';
import { action, element, icon, iconAction, setControlLabel } from './ui';
import { routeToJourney, valhallaRoutes } from './valhalla';
import type { StreetMode } from './valhalla';

// Web prototype of turn-by-turn guidance. It reads the same Valhalla OSRM-shaped routes that
// Ferrostar uses on Android and iOS. Browsers stop sending locations once the screen locks, so
// this keeps the screen awake where the browser allows it and says so where it does not.

export type NavigationHost = {
  map(): MapView | undefined;
  /** Formats an ISO time as a clock time in the user's preferred style. */
  time(value: string): string;
  /** Called after guidance ends, to bring the directions panel back. */
  ended(): void;
};

type Fix = { point: LonLat; accuracy: number; heading?: number; speed?: number };

const offRouteMetres: Record<StreetMode, number> = { CAR: 45, BIKE: 30, WALK: 25 };
const simulatedSpeed: Record<StreetMode, number> = { CAR: 14, BIKE: 5, WALK: 1.5 };
const noChoices: Journey[] = [];
let active: { stop(): void } | undefined;
const screenNotice = 'Keep the screen on. Guidance pauses when your phone locks.';

/** What is read out: everything, only news such as a new route, or nothing. */
type Sound = 'all' | 'alerts' | 'muted';
const soundKey = 'wayline-voice-muted';
const storedSound: Record<Sound, string> = { all: '0', alerts: 'alerts', muted: '1' };
const sounds: Record<Sound, { icon: string; label: string; next: Sound }> = {
  all: { icon: 'volume-2', label: 'All directions', next: 'alerts' },
  alerts: { icon: 'volume-1', label: 'Alerts only', next: 'muted' },
  muted: { icon: 'volume-x', label: 'Muted', next: 'all' },
};

function readSound(): Sound {
  try {
    const stored = localStorage.getItem(soundKey);
    return stored === '1' ? 'muted' : stored === 'alerts' ? 'alerts' : 'all';
  } catch { return 'all'; }
}

const svgNamespace = 'http://www.w3.org/2000/svg';
const pathData = (points: [number, number][]) => points.map(([x, y], index) => (index ? 'L' : 'M') + x + ' ' + y).join('');

/** One lane with its arrows. The arrow to follow stands out from the lane's others. */
function laneIcon(lane: Lane) {
  const { arrows, shift } = laneDrawing(lane);
  const svg = document.createElementNS(svgNamespace, 'svg');
  svg.setAttribute('viewBox', -shift + ' 0 24 24');
  svg.append(...arrows.map(({ line, head, dim }) => {
    const path = document.createElementNS(svgNamespace, 'path');
    path.setAttribute('d', pathData(line) + pathData(head));
    if (dim) path.classList.add('dim');
    return path;
  }));
  const box = element('span', lane.usable ? 'nav-lane usable' : 'nav-lane');
  box.append(svg);
  return box;
}

function maneuverIcon({ type, modifier }: NavInstruction) {
  if (type === 'arrive') return 'flag';
  if (type === 'roundabout' || type === 'rotary' || type === 'exit roundabout') return 'rotate-ccw';
  if (type === 'merge') return 'merge';
  if (type === 'fork' || type === 'off ramp') return modifier?.includes('left') ? 'arrow-up-left' : 'arrow-up-right';
  switch (modifier) {
    case 'uturn': return 'undo-2';
    case 'sharp left': case 'left': return 'corner-up-left';
    case 'sharp right': case 'right': return 'corner-up-right';
    case 'slight left': return 'arrow-up-left';
    case 'slight right': return 'arrow-up-right';
    default: return 'arrow-up';
  }
}

function durationText(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60 ? minutes + ' min' : Math.floor(minutes / 60) + ' h ' + (minutes % 60) + ' min';
}

const savedSpotWords = {
  saved: 'Parking spot saved in this browser.',
  unlocated: 'Couldn’t find where you are, so no parking spot was saved.',
  unkept: 'This browser couldn’t keep your parking spot.',
};

/** Where to ask for the device's position. A simulated journey has none, so it answers with `lastSeen`. */
function positionSource(lastSeen: () => LonLat) {
  if (!simulationSpeed()) return navigator.geolocation;
  return {
    getCurrentPosition(found: PositionCallback) {
      const [longitude, latitude] = lastSeen();
      found({ coords: { longitude, latitude } } as GeolocationPosition);
    },
  };
}

/** "Save parking spot", beside "Walk from here". `dispose` stops it following the pin. */
function parkingButton(lastSeen: () => LonLat, say: (words: string) => void) {
  const button = element('button', 'nav-walk-button nav-park-button');
  button.type = 'button';
  button.hidden = true;
  const text = element('span', '', 'Save parking spot');
  button.append(icon('circle-parking'), text);
  /** When this button saved the pin, to say so for as long as that pin is the one kept. */
  let savedAt: number | undefined;
  let locating = false;
  function sync() {
    button.setAttribute('aria-disabled', String(locating));
    const kept = savedAt !== undefined && readParking()?.at === savedAt;
    text.textContent = locating ? 'Finding you…' : kept ? 'Parking saved' : 'Save parking spot';
  }
  async function save() {
    if (locating) return;
    locating = true;
    sync();
    const result = await saveParkingHere(positionSource(lastSeen));
    locating = false;
    if (result === 'saved') savedAt = readParking()?.at;
    sync();
    if (result !== 'superseded') say(savedSpotWords[result]);
  }
  button.addEventListener('click', () => void save());
  return { button, dispose: onParkingChange(sync) };
}

/** True when this browser can follow a route: it needs a location source and a Valhalla route. */
export function stopNavigation() {
  active?.stop();
}

export function startNavigation(journey: Journey, host: NavigationHost) {
  const plan = journey.navigation;
  if (!plan) return;
  active?.stop();
  const mode = plan.mode as StreetMode;
  const options = plan.options;
  let route: OsrmRoute = plan.route;
  let trip: NavTrip = createTrip(route);
  let destinations = plan.destinations;
  let voice = new VoiceQueue();
  let along = 0;
  let legOffset = 0;
  let strikes = 0;
  let currentPoint: LonLat = trip.points[0];
  /** Where the location last was, before it was snapped to the route: where a car would be left. */
  let fixPoint: LonLat | undefined;
  let currentHeading: number | undefined;
  let follow = true;
  let heard = readSound();
  let laneVoice = new LaneVoice();
  const alerts = mode === 'CAR' ? new DriveAlerts(readAlertsOff()) : undefined;
  const roadAlerts = alerts && followRoadAlerts(alerts);
  alerts?.start(trip);
  roadAlerts?.start(trip);
  let rerouting: AbortController | undefined;
  let lastReroute = 0;
  let lastFix = Date.now();
  let watchId: number | undefined;
  let simulation: number | undefined;
  let wakeLock: WakeLockSentinel | undefined;
  let finished = false;
  /** Turns of the routes this trip has replaced, which can still be reported. */
  let replacedTurns: Turn[] = [];
  let gpsCheck: number | undefined;
  let lastRemaining = trip.length;
  let arrivalKey: string | undefined;
  let arrivalAbort: AbortController | undefined;
  let arrivalData: ArrivalGuidance | undefined;

  // Guidance view.
  const overlay = element('section', 'nav-overlay');
  overlay.setAttribute('aria-label', 'Turn-by-turn guidance');
  const banner = element('div', 'nav-banner');
  const bannerIcon = element('span', 'nav-maneuver');
  const bannerText = element('div', 'nav-banner-text');
  const bannerDistance = element('strong', 'nav-distance');
  const bannerInstruction = element('span', 'nav-instruction');
  const bannerLandmark = element('span', 'nav-landmark');
  bannerLandmark.hidden = true;
  bannerText.append(bannerDistance, bannerInstruction, bannerLandmark);
  const laneStrip = element('div', 'nav-lanes');
  laneStrip.setAttribute('role', 'img');
  laneStrip.hidden = true;
  banner.append(bannerIcon, bannerText, laneStrip);
  const then = element('div', 'nav-then');
  then.hidden = true;
  // Not a live region: it is read out once, with the directions, and its distance changes all the time.
  const alertLine = element('div', 'nav-alert');
  alertLine.hidden = true;
  const alertText = element('strong');
  const alertDistance = element('span');
  alertLine.append(icon('triangle-alert'), alertText, alertDistance);
  const notice = element('p', 'nav-notice');
  notice.hidden = true;
  const spokenText = element('p', 'sr-only');
  spokenText.setAttribute('aria-live', 'polite');
  const speedPanel = element('div', 'nav-speed');
  speedPanel.hidden = true;
  const limitSign = element('span', 'nav-limit');
  limitSign.setAttribute('role', 'img');
  const speedNow = element('span', 'nav-speed-now');
  const speedValue = element('strong');
  const speedUnits = element('span');
  const speedOver = element('span', 'sr-only', 'over the limit');
  speedNow.append(speedValue, speedUnits, speedOver);
  speedPanel.append(limitSign, speedNow);
  const report = action('Report this turn', 'flag', () => reportTurn(), 'nav-report');
  report.hidden = !notesEnabled;
  const side = element('div', 'nav-side');
  side.append(speedPanel, report);
  const alongDrawer = element('section', 'nav-along');
  alongDrawer.setAttribute('aria-label', 'Search along route');
  alongDrawer.hidden = true;
  const arrivalCard = element('section', 'nav-arrival-card');
  arrivalCard.setAttribute('aria-label', 'Arrival details');
  arrivalCard.hidden = true;
  const arrivalInfo = element('span', 'nav-arrival-info');
  const walkFromHere = element('button', 'nav-walk-button');
  walkFromHere.type = 'button';
  walkFromHere.append(icon('footprints'), element('span', '', 'Walk from here'));
  walkFromHere.hidden = true;
  const saveSpot = parkingButton(() => fixPoint ?? currentPoint,
    // The answer can come after guidance has closed.
    (words) => overlay.isConnected ? showNotice(words, 5) : showMapStatus(words, { dismissible: true, autoHideMs: 6000 }));
  const arrivalActions = element('span', 'nav-arrival-actions');
  arrivalActions.append(walkFromHere, saveSpot.button);
  arrivalCard.append(arrivalInfo, arrivalActions);
  const footer = element('div', 'nav-footer');
  const summary = element('div', 'nav-summary');
  const arrival = element('strong', 'nav-arrival');
  const remaining = element('span', 'nav-remaining');
  summary.append(arrival, remaining);
  const sound = iconAction(sounds[heard].icon, 'Sound: ' + sounds[heard].label, () => setSound(sounds[heard].next), 'nav-button');
  const searchButton = iconAction('search', 'Search along route', () => toggleRouteSearch(), 'nav-button');
  searchButton.setAttribute('aria-expanded', 'false');
  const recentre = iconAction('locate-fixed', 'Re-centre', () => { follow = true; recentre.hidden = true; }, 'nav-button');
  recentre.hidden = true;
  const exit = element('button', 'nav-exit', 'Exit');
  exit.type = 'button';
  exit.addEventListener('click', () => stop());
  footer.append(sound, searchButton, summary, recentre, exit);
  overlay.append(banner, then, alertLine, notice, spokenText, side, alongDrawer, arrivalCard, footer);
  document.body.append(overlay);
  document.documentElement.classList.add('navigating');
  exit.focus({ preventScroll: true });

  function tripLegEndOffsets(current: NavTrip) {
    const ends: number[] = [];
    for (const step of current.steps) ends[step.leg] = step.start + step.length;
    return ends;
  }

  const alongPanel = createRouteSearchPanel(alongDrawer, {
    route() {
      const position = locate(trip, currentPoint, along);
      const progress = progressAt(trip, { ...position, along });
      return {
        points: trip.points,
        fromAlong: along,
        legEndOffsets: tripLegEndOffsets(trip),
        detourContext: {
          mode,
          origin: currentPoint,
          destinations,
          baseDuration: progress.remainingDuration,
          baseDistance: progress.remainingDistance,
          options,
          legOffset,
        },
      };
    },
    mapPlaces: () => host.map()?.namedPlacesNearby?.() ?? [],
    mode: () => mode,
    canAddStop: () => destinations.length < 9,
    onResults: (places) => host.map()?.setResultPins(places),
    onClose: () => toggleRouteSearch(false),
    addStop: (match) => { void addNavigationStop(match.place, match.legIndex); },
  });

  function toggleRouteSearch(open = alongDrawer.hidden) {
    alongDrawer.hidden = !open;
    searchButton.setAttribute('aria-expanded', String(open));
    if (open) {
      alongPanel.focusInput();
    } else {
      alongPanel.clear();
      searchButton.focus({ preventScroll: true });
    }
  }

  const mapElement = document.getElementById('map');
  const stopFollowing = () => {
    if (!follow) return;
    follow = false;
    recentre.hidden = false;
  };
  mapElement?.addEventListener('pointerdown', stopFollowing);
  mapElement?.addEventListener('wheel', stopFollowing, { passive: true });

  function setSound(value: Sound) {
    heard = value;
    try { localStorage.setItem(soundKey, storedSound[value]); } catch { /* private browsing */ }
    sound.replaceChildren(icon(sounds[value].icon));
    setControlLabel(sound, 'Sound: ' + sounds[value].label);
    showNotice(sounds[value].label, 2);
    if (value !== 'all') window.speechSynthesis?.cancel();
  }

  /** Reads a direction out, or news that still matters when directions are off. `after` is what was said just before it. */
  function speak(text: string, news = false, after = '') {
    spokenText.textContent = after ? after + ' ' + text : text;
    if (!(heard === 'all' || heard === 'alerts' && news) || !('speechSynthesis' in window)) return;
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = document.documentElement.lang || 'en';
    speechSynthesis.speak(utterance);
  }

  let noticeTimer: number | undefined;
  function showNotice(text: string, seconds = 0) {
    window.clearTimeout(noticeTimer);
    notice.textContent = text;
    notice.hidden = !text;
    if (text && seconds) noticeTimer = window.setTimeout(() => showNotice(''), seconds * 1000);
  }

  const turnsHere = () => turnsAround(trip, locate(trip, currentPoint, along).stepIndex, mode);

  /** Keeps the turns around here before a new route takes over, because a wrong one is often why it's needed. */
  function keepTurns() {
    if (along) replacedTurns = [...turnsHere(), ...replacedTurns].slice(0, 6);
  }

  /** Saves the closest turn for after the trip, so nothing has to be typed on the way. */
  function reportTurn() {
    const turn = nearestTurn([...replacedTurns, ...turnsHere()], currentPoint);
    if (turn) saveTurn(turn);
    showNotice(turn ? 'Saved to report later: ' + turn.instruction : 'There’s no turn to report here.', 5);
    if (turn) speak('Turn saved.', true);
  }

  async function keepAwake() {
    if (!('wakeLock' in navigator)) {
      showNotice(screenNotice, 10);
      return;
    }
    try {
      const lock = await navigator.wakeLock.request('screen');
      // Guidance may have ended while the browser was deciding.
      if (overlay.isConnected) wakeLock = lock;
      else await lock.release();
    } catch {
      showNotice(screenNotice, 10);
    }
  }
  const onVisible = () => { if (document.visibilityState === 'visible' && !finished) void keepAwake(); };
  document.addEventListener('visibilitychange', onVisible);

  function drawRoute() {
    const places = [{ point: trip.points[0] }, ...destinations.map((point) => ({ point }))]
      .map(({ point }, index) => ({ id: 'navigation:' + index, name: index ? 'Destination' : 'Start', point, kind: 'Coordinates' }) as Place);
    host.map()?.setRoute(routeToJourney(route, places, mode, { kind: 'now' }, options), noChoices);
  }

  function syncArrivalCard(remainingMetres: number) {
    const known = hasArrivalData(arrivalData) ? arrivalData : undefined;
    const parts: string[] = [];
    if (known?.entrances.length) {
      parts.push(known.entrances.some((entry) => entry.kind === 'main') ? 'Main entrance highlighted' : 'Entrance highlighted');
    }
    if (mode === 'CAR' && known?.parking.length) {
      const lot = known.parking[0];
      parts.push(lot.name ? `Parking: ${lot.name} (${formatRoundedDistance(lot.distanceMetres)})` : `Public parking ${formatRoundedDistance(lot.distanceMetres)} away`);
    }
    arrivalInfo.textContent = parts.join(' · ');
    arrivalInfo.hidden = !parts.length;
    walkFromHere.hidden = !(known && mode === 'CAR' && (finished || remainingMetres <= 120));
    // Offered beside "Walk from here", and when a drive ends with nothing known about the door.
    saveSpot.button.hidden = !(mode === 'CAR' && (finished || !walkFromHere.hidden));
    arrivalCard.hidden = !parts.length && walkFromHere.hidden && saveSpot.button.hidden;
  }

  function clearArrival() {
    arrivalKey = undefined;
    arrivalAbort?.abort();
    arrivalAbort = undefined;
    arrivalData = undefined;
    arrivalCard.hidden = true;
    walkFromHere.hidden = true;
    saveSpot.button.hidden = true;
    host.map()?.setArrival?.(undefined);
  }

  function maybeFetchArrival(remainingMetres: number) {
    lastRemaining = remainingMetres;
    if (finished || destinations.length !== 1 || !nearArrival(remainingMetres, Boolean(arrivalKey))) {
      if (!finished && arrivalKey) clearArrival();
      else syncArrivalCard(remainingMetres);
      return;
    }
    const destination = destinations[0];
    const key = destination.map((value) => value.toFixed(5)).join(',');
    if (key === arrivalKey) {
      syncArrivalCard(remainingMetres);
      return;
    }
    arrivalAbort?.abort();
    arrivalKey = key;
    const controller = new AbortController();
    arrivalAbort = controller;
    void fetchArrivalGuidance(destination, mode === 'CAR', controller.signal).then((guidance) => {
      if (controller.signal.aborted || arrivalKey !== key) return;
      arrivalData = guidance;
      if (hasArrivalData(guidance)) host.map()?.setArrival?.(guidance);
      else host.map()?.setArrival?.(undefined);
      syncArrivalCard(lastRemaining);
    });
  }

  walkFromHere.addEventListener('click', () => {
    if (mode !== 'CAR' || !destinations.length) return;
    const target = bestWalkTarget(arrivalData, destinations[0]);
    walkFromHere.disabled = true;
    showNotice('Starting walk to entrance…');
    void valhallaRoutes({ points: [currentPoint, target], mode: 'WALK' })
      .then(([walkRoute]) => {
        if (!overlay.isConnected) return;
        const places: Place[] = [
          { id: 'navigation:0', name: 'Parked car', point: currentPoint, kind: 'Coordinates' },
          { id: 'navigation:1', name: 'Entrance', point: target, kind: 'Coordinates' },
        ];
        stop(false);
        startNavigation(routeToJourney(walkRoute, places, 'WALK', { kind: 'now' }), host);
      })
      .catch(() => {
        walkFromHere.disabled = false;
        showNotice('Could not start walking directions.', 4);
      });
  });

  // The cue for each step's turn, once one is clear. Lights come from the map's own overlay files and places from the
  // tiles already drawn, so nothing about the route is sent anywhere it wasn't before.
  let signalsNear: { stepIndex: number; points?: LonLat[] } | undefined;
  const cues = new Map<number, Landmark>();
  function landmarkFor(stepIndex: number, toManeuver: number) {
    const found = cues.get(stepIndex);
    const turn = landmarkTurn(trip, stepIndex);
    if (found || !turn || toManeuver > 600) return found;
    if (signalsNear?.stepIndex !== stepIndex) {
      const wanted: NonNullable<typeof signalsNear> = signalsNear = { stepIndex };
      const [lon, lat] = turn.location;
      void mapDetailsAround([lon - 0.01, lat - 0.006, lon + 0.01, lat + 0.006]).then(({ features }) => {
        wanted.points = features.flatMap(({ geometry, properties }) =>
          geometry.type === 'Point' && properties.detail === 'traffic_signals' ? [geometry.coordinates as LonLat] : []);
      });
    }
    // Wait for the lights, so a place isn't named where "at the lights" would have been.
    if (!signalsNear.points) return undefined;
    const cue = turnLandmark(trip, stepIndex, signalsNear.points, host.map()?.namedPlacesNearby?.() ?? []);
    if (cue) cues.set(stepIndex, cue);
    return cue;
  }
  function forgetLandmarks() {
    cues.clear();
    signalsNear = undefined;
  }

  function render(instruction: NavInstruction, toManeuver: number, remainingMetres: number, remainingSeconds: number,
    cue?: Landmark) {
    bannerLandmark.textContent = cue ? landmarkWords(cue).replace(/^./, (first) => first.toUpperCase()) : '';
    bannerLandmark.hidden = !cue;
    bannerIcon.replaceChildren(icon(maneuverIcon(instruction)));
    bannerDistance.textContent = instruction.type === 'arrive' && toManeuver < 20 ? '' : formatRoundedDistance(toManeuver);
    bannerInstruction.textContent = instruction.text;
    then.textContent = instruction.then ? 'Then ' + instruction.then.replace(/^./, (first) => first.toLowerCase()) : '';
    then.hidden = !instruction.then;
    arrival.textContent = host.time(new Date(Date.now() + remainingSeconds * 1000).toISOString());
    remaining.textContent = durationText(remainingSeconds) + ' · ' + formatRoundedDistance(remainingMetres);
    maybeFetchArrival(remainingMetres);
  }

  let drawnLanes = '';
  function renderLanes(lanes: Lane[]) {
    const drawn = JSON.stringify(lanes);
    if (drawn === drawnLanes) return;
    drawnLanes = drawn;
    laneStrip.hidden = !lanes.length;
    laneStrip.replaceChildren(...lanes.map(laneIcon));
    laneStrip.setAttribute('aria-label', laneAdvice(lanes) ?? (lanes.every(({ usable }) => usable) ? 'Any lane'
      : 'Lanes to use, from the left: ' + lanes.flatMap(({ usable }, index) => usable ? [index + 1] : []).join(', ')));
  }

  /** The alert for something ahead, with the distance to it. */
  function renderAlert(text = '', metres = 0) {
    alertLine.hidden = !text;
    alertText.textContent = text;
    alertDistance.textContent = text && formatRoundedDistance(metres);
  }

  /** Lanes, the speed limit and the speed. Nothing to show clears them, and the alert. */
  function renderDrive(status?: DriveStatus) {
    if (!status) renderAlert();
    const { limit, speed, unit = 'km/h', over = false } = status ?? {};
    renderLanes(status?.lanes ?? []);
    limitSign.hidden = !limit;
    if (limit) {
      limitSign.classList.toggle('square', limit.square);
      limitSign.replaceChildren(...limit.square ? [element('small', '', 'LIMIT')] : [], element('strong', '', String(limit.value)));
      limitSign.setAttribute('aria-label', 'Speed limit ' + limit.value + ' ' + limit.unit);
    }
    speedNow.hidden = speed == null;
    speedValue.textContent = String(speed ?? '');
    speedUnits.textContent = unit;
    speedNow.classList.toggle('over', over);
    speedOver.hidden = !over;
    speedPanel.hidden = !limit && speed == null;
  }

  function arrive() {
    finished = true;
    renderDrive();
    lastRemaining = 0;
    stopWatching();
    bannerIcon.replaceChildren(icon('flag'));
    bannerDistance.textContent = '';
    bannerInstruction.textContent = 'You have arrived';
    bannerLandmark.hidden = true;
    then.hidden = report.hidden = true;
    remaining.textContent = '';
    arrival.textContent = 'Arrived';
    exit.textContent = 'Done';
    showNotice('');
    syncArrivalCard(0);
  }

  async function reroute(fix: Fix) {
    if (rerouting || Date.now() - lastReroute < 8000) return;
    lastReroute = Date.now();
    const controller = new AbortController();
    rerouting = controller;
    showNotice('Finding a new route…');
    try {
      const [next] = await valhallaRoutes({
        points: [fix.point, ...destinations], mode, options,
        heading: (fix.speed ?? 0) > 1 && Number.isFinite(fix.heading) ? fix.heading : undefined,
      }, controller.signal);
      if (finished || controller.signal.aborted) return;
      keepTurns();
      route = next;
      trip = createTrip(route);
      voice = new VoiceQueue();
      laneVoice = new LaneVoice();
      alerts?.start(trip);
      roadAlerts?.start(trip);
      forgetLandmarks();
      along = 0;
      legOffset = 0;
      strikes = 0;
      drawRoute();
      showNotice('');
      speak('New route.', true);
      update(fix);
    } catch (error) {
      // Adding a stop calls this off and says what it's doing itself.
      if (!finished && !controller.signal.aborted) showNotice(error instanceof Error ? error.message : '', 8);
    } finally {
      if (rerouting === controller) rerouting = undefined;
    }
  }

  async function addNavigationStop(place: Place, legIndex: number) {
    if (finished) return;
    if (destinations.length >= 9) {
      showNotice('You can add up to nine destinations.', 5);
      return;
    }
    const insertAt = Math.max(0, Math.min(destinations.length, legIndex - legOffset));
    const nextDestinations = [...destinations.slice(0, insertAt), place.point, ...destinations.slice(insertAt)];
    toggleRouteSearch(false);
    rerouting?.abort();
    const controller = new AbortController();
    rerouting = controller;
    showNotice('Adding ' + place.name + '…');
    try {
      const [next] = await valhallaRoutes({
        points: [currentPoint, ...nextDestinations],
        mode,
        options,
        heading: currentHeading,
      }, controller.signal);
      if (finished || controller.signal.aborted) return;
      destinations = nextDestinations;
      keepTurns();
      route = next;
      trip = createTrip(route);
      voice = new VoiceQueue();
      laneVoice = new LaneVoice();
      alerts?.start(trip);
      roadAlerts?.start(trip);
      forgetLandmarks();
      along = 0;
      legOffset = 0;
      strikes = 0;
      drawRoute();
      const progress = progressAt(trip, locate(trip, currentPoint));
      render(progress.instruction, progress.distanceToManeuver, progress.remainingDistance, progress.remainingDuration);
      showNotice('Stop added: ' + place.name, 4);
      speak('Stop added: ' + place.name + '.', true);
    } catch (error) {
      if (!finished && !controller.signal.aborted) {
        showNotice(error instanceof Error ? error.message : 'Could not add this stop.', 5);
      }
    } finally {
      if (rerouting === controller) rerouting = undefined;
    }
  }

  function update(fix: Fix) {
    if (finished) return;
    lastFix = Date.now();
    fixPoint = fix.point;
    const position = locate(trip, fix.point, along);
    const check = offRouteCheck(strikes, position.offRoute, fix.accuracy, offRouteMetres[mode]);
    strikes = check.strikes;
    const onRoute = position.offRoute <= offRouteMetres[mode] + Math.min(fix.accuracy, 60);
    const heading = !onRoute && Number.isFinite(fix.heading) && (fix.speed ?? 0) > 1 ? fix.heading! : position.bearing;
    currentPoint = onRoute ? position.snapped : fix.point;
    currentHeading = (fix.speed ?? 0) > 1 && Number.isFinite(fix.heading) ? fix.heading : position.bearing;
    host.map()?.setNavigation({ point: currentPoint, bearing: heading, follow });
    if (mode === 'CAR' && !onRoute) {
      renderDrive(driveStatus(trip, progressAt(trip, position), fix.speed, false));
      renderAlert();
    }
    if (check.offRoute) {
      void reroute(fix);
      return;
    }
    if (!onRoute) return;
    along = Math.max(along, position.along);
    const progress = progressAt(trip, { ...position, along });
    // Drop destinations that are behind us, so a reroute only goes to the stops still ahead.
    const leg = trip.steps[progress.stepIndex].leg;
    if (leg > legOffset) {
      destinations = destinations.slice(leg - legOffset);
      legOffset = leg;
    }
    const cue = landmarkFor(progress.stepIndex, progress.distanceToManeuver);
    render(progress.instruction, progress.distanceToManeuver, progress.remainingDistance, progress.remainingDuration, cue);
    const announcement = voice.due(trip, progress.stepIndex, progress.distanceToManeuver);
    if (mode === 'CAR') renderDrive(driveStatus(trip, progress, fix.speed));
    let said = '';
    if (announcement) {
      const words = mode === 'CAR' ? laneVoice.words(trip, progress.stepIndex, announcement) : announcement.announcement;
      said = withLandmark(words, landmarkTurn(trip, progress.stepIndex)?.modifier, cue);
      speak(said);
    }
    roadAlerts?.near(along);
    const ahead = alerts?.at(along, fix.speed);
    renderAlert(ahead && alertWords(ahead.alert), ahead?.metres);
    if (ahead?.say.length) speak(ahead.say.map((alert) => alertWords(alert) + '.').join(' '), true, said);
    if (progress.arrived) arrive();
  }

  function stopWatching() {
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    window.clearInterval(simulation);
    watchId = simulation = undefined;
    rerouting?.abort();
  }

  function stop(notifyHost = true) {
    if (!overlay.isConnected) return;
    finished = true;
    saveSpot.dispose();
    alongPanel.clear();
    clearArrival();
    stopWatching();
    window.clearInterval(gpsCheck);
    if ('speechSynthesis' in window) speechSynthesis.cancel();
    void wakeLock?.release().catch(() => undefined);
    document.removeEventListener('visibilitychange', onVisible);
    mapElement?.removeEventListener('pointerdown', stopFollowing);
    mapElement?.removeEventListener('wheel', stopFollowing);
    overlay.remove();
    document.documentElement.classList.remove('navigating');
    host.map()?.setResultPins([]);
    host.map()?.setNavigation();
    active = undefined;
    if (notifyHost) host.ended();
  }
  active = { stop };

  void keepAwake();
  drawRoute();
  const first = progressAt(trip, locate(trip, trip.points[0]));
  render(first.instruction, first.distanceToManeuver, first.remainingDistance, first.remainingDuration);
  // Speak inside the tap that started guidance; iOS only allows speech that a gesture began.
  const opening = voice.due(trip, first.stepIndex, first.distanceToManeuver)?.announcement;
  if (opening && heard === 'all') speak(opening);
  else speak('Starting route.', true);

  const speed = simulationSpeed();
  if (speed) {
    const points = simulate(trip, simulatedSpeed[mode] * speed);
    simulation = window.setInterval(() => {
      const next = points.next();
      if (next.done) { window.clearInterval(simulation); return; }
      update({ point: next.value.point, accuracy: 5, heading: next.value.bearing, speed: simulatedSpeed[mode] });
    }, 1000);
    showNotice('Simulated journey', 6);
  } else {
    let firstFix = true;
    watchId = navigator.geolocation.watchPosition(({ coords }) => {
      const fix: Fix = {
        point: [coords.longitude, coords.latitude], accuracy: coords.accuracy,
        heading: coords.heading ?? undefined, speed: coords.speed ?? undefined,
      };
      if (notice.textContent === 'Waiting for your location…') showNotice('');
      // The planned route may start somewhere else; guide from where the traveller is.
      if (firstFix && distance(fix.point, trip.points[0]) > 150) {
        firstFix = false;
        lastReroute = 0;
        void reroute(fix);
        return;
      }
      firstFix = false;
      update(fix);
    }, (error) => {
      showNotice(error.code === error.PERMISSION_DENIED
        ? 'Allow location access to follow this route.' : 'Waiting for your location…');
    }, { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 });
  }
  gpsCheck = window.setInterval(() => {
    if (finished || speed || Date.now() - lastFix <= 12_000) return;
    renderDrive();
    if (!notice.textContent) showNotice('Waiting for your location…');
  }, 4000);
}

