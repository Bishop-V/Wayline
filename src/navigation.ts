import {
  arrivalApproachMetres, bestWalkTarget, fetchArrivalGuidance, hasArrivalData,
} from './arrival';
import type { ArrivalGuidance } from './arrival';
import type { MapView } from './map-renderer';
import type { Journey } from './motis';
import {
  createTrip, distance, formatSpokenDistance, locate, offRouteCheck, progressAt, simulate, VoiceQueue,
} from './navigation-core';
import type { LonLat, NavInstruction, NavTrip, OsrmRoute } from './navigation-core';
import type { Place } from './places';
import { createRouteSearchPanel } from './route-search';
import { element, icon, iconAction, setControlLabel } from './ui';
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

function readMuted() {
  try { return localStorage.getItem('wayline-voice-muted') === '1'; } catch { return false; }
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

function distanceText(metres: number) {
  return metres >= 1000 ? (metres / 1000).toFixed(metres >= 10_000 ? 0 : 1) + ' km' : formatSpokenDistance(metres);
}

/** True when this browser can follow a route: it needs a location source and a Valhalla route. */
export function canNavigate(journey: Journey) {
  return !!journey.navigation && ('geolocation' in navigator || simulationSpeed() > 0);
}

function simulationSpeed() {
  const value = new URLSearchParams(location.search).get('simulate');
  if (value === null) return 0;
  return Math.min(20, Math.max(0.25, Number(value) || 1));
}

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
  let currentHeading: number | undefined;
  let follow = true;
  let muted = readMuted();
  let rerouting: AbortController | undefined;
  let lastReroute = 0;
  let lastFix = Date.now();
  let watchId: number | undefined;
  let simulation: number | undefined;
  let wakeLock: WakeLockSentinel | undefined;
  let finished = false;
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
  bannerText.append(bannerDistance, bannerInstruction);
  banner.append(bannerIcon, bannerText);
  const then = element('div', 'nav-then');
  then.hidden = true;
  const notice = element('p', 'nav-notice');
  notice.hidden = true;
  const spokenText = element('p', 'sr-only');
  spokenText.setAttribute('aria-live', 'polite');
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
  arrivalCard.append(arrivalInfo, walkFromHere);
  const footer = element('div', 'nav-footer');
  const summary = element('div', 'nav-summary');
  const arrival = element('strong', 'nav-arrival');
  const remaining = element('span', 'nav-remaining');
  summary.append(arrival, remaining);
  const sound = iconAction(muted ? 'volume-x' : 'volume-2', muted ? 'Unmute voice' : 'Mute voice', () => setMuted(!muted), 'nav-button');
  const searchButton = iconAction('search', 'Search along route', () => toggleRouteSearch(), 'nav-button');
  searchButton.setAttribute('aria-expanded', 'false');
  const recentre = iconAction('locate-fixed', 'Re-centre', () => { follow = true; recentre.hidden = true; }, 'nav-button');
  recentre.hidden = true;
  const exit = element('button', 'nav-exit', 'Exit');
  exit.type = 'button';
  exit.addEventListener('click', () => stop());
  footer.append(sound, searchButton, summary, recentre, exit);
  overlay.append(banner, then, notice, spokenText, alongDrawer, arrivalCard, footer);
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

  function setMuted(value: boolean) {
    muted = value;
    try { localStorage.setItem('wayline-voice-muted', value ? '1' : '0'); } catch { /* private browsing */ }
    sound.replaceChildren(icon(value ? 'volume-x' : 'volume-2'));
    setControlLabel(sound, value ? 'Unmute voice' : 'Mute voice');
    if (value) window.speechSynthesis?.cancel();
  }

  function speak(text: string) {
    spokenText.textContent = text;
    if (muted || !('speechSynthesis' in window)) return;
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

  async function keepAwake() {
    if (!('wakeLock' in navigator)) {
      showNotice(screenNotice, 10);
      return;
    }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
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
    if (!hasArrivalData(arrivalData)) {
      arrivalCard.hidden = true;
      walkFromHere.hidden = true;
      return;
    }
    const parts: string[] = [];
    if (arrivalData.entrances.length) {
      parts.push(arrivalData.entrances.some((entry) => entry.kind === 'main') ? 'Main entrance highlighted' : 'Entrance highlighted');
    }
    if (mode === 'CAR' && arrivalData.parking.length) {
      const lot = arrivalData.parking[0];
      parts.push(lot.name ? `Parking: ${lot.name} (${lot.distanceMetres} m)` : `Public parking ${lot.distanceMetres} m away`);
    }
    arrivalInfo.textContent = parts.join(' · ');
    walkFromHere.hidden = !(mode === 'CAR' && (finished || remainingMetres <= 120));
    arrivalCard.hidden = !parts.length && walkFromHere.hidden;
  }

  function clearArrival() {
    arrivalKey = undefined;
    arrivalAbort?.abort();
    arrivalAbort = undefined;
    arrivalData = undefined;
    arrivalCard.hidden = true;
    walkFromHere.hidden = true;
    host.map()?.setArrival?.(undefined);
  }

  function maybeFetchArrival(remainingMetres: number) {
    lastRemaining = remainingMetres;
    if (finished || destinations.length !== 1 || remainingMetres > arrivalApproachMetres) {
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

  function render(instruction: NavInstruction, toManeuver: number, remainingMetres: number, remainingSeconds: number) {
    bannerIcon.replaceChildren(icon(maneuverIcon(instruction)));
    bannerDistance.textContent = instruction.type === 'arrive' && toManeuver < 20 ? '' : distanceText(toManeuver);
    bannerInstruction.textContent = instruction.text;
    then.textContent = instruction.then ? 'Then ' + instruction.then.replace(/^./, (first) => first.toLowerCase()) : '';
    then.hidden = !instruction.then;
    arrival.textContent = host.time(new Date(Date.now() + remainingSeconds * 1000).toISOString());
    remaining.textContent = durationText(remainingSeconds) + ' · ' + distanceText(remainingMetres);
    maybeFetchArrival(remainingMetres);
  }

  function arrive() {
    finished = true;
    lastRemaining = 0;
    stopWatching();
    bannerIcon.replaceChildren(icon('flag'));
    bannerDistance.textContent = '';
    bannerInstruction.textContent = 'You have arrived';
    then.hidden = true;
    remaining.textContent = '';
    arrival.textContent = 'Arrived';
    exit.textContent = 'Done';
    showNotice('');
    syncArrivalCard(0);
  }

  async function reroute(fix: Fix) {
    if (rerouting || Date.now() - lastReroute < 8000) return;
    lastReroute = Date.now();
    rerouting = new AbortController();
    showNotice('Finding a new route…');
    try {
      const [next] = await valhallaRoutes({
        points: [fix.point, ...destinations], mode, options,
        heading: (fix.speed ?? 0) > 1 && Number.isFinite(fix.heading) ? fix.heading : undefined,
      }, rerouting.signal);
      if (finished) return;
      route = next;
      trip = createTrip(route);
      voice = new VoiceQueue();
      along = 0;
      legOffset = 0;
      strikes = 0;
      drawRoute();
      showNotice('');
      update(fix);
    } catch (error) {
      if (!finished) showNotice(error instanceof Error && !rerouting.signal.aborted ? error.message : '');
    } finally {
      rerouting = undefined;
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
      route = next;
      trip = createTrip(route);
      voice = new VoiceQueue();
      along = 0;
      legOffset = 0;
      strikes = 0;
      drawRoute();
      const progress = progressAt(trip, locate(trip, currentPoint));
      render(progress.instruction, progress.distanceToManeuver, progress.remainingDistance, progress.remainingDuration);
      showNotice('Stop added: ' + place.name, 4);
      speak('Stop added: ' + place.name + '.');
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
    const position = locate(trip, fix.point, along);
    const check = offRouteCheck(strikes, position.offRoute, fix.accuracy, offRouteMetres[mode]);
    strikes = check.strikes;
    const onRoute = position.offRoute <= offRouteMetres[mode] + Math.min(fix.accuracy, 60);
    const heading = !onRoute && Number.isFinite(fix.heading) && (fix.speed ?? 0) > 1 ? fix.heading! : position.bearing;
    currentPoint = onRoute ? position.snapped : fix.point;
    currentHeading = (fix.speed ?? 0) > 1 && Number.isFinite(fix.heading) ? fix.heading : position.bearing;
    host.map()?.setNavigation({ point: currentPoint, bearing: heading, follow });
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
    render(progress.instruction, progress.distanceToManeuver, progress.remainingDistance, progress.remainingDuration);
    const announcement = voice.due(trip, progress.stepIndex, progress.distanceToManeuver);
    if (announcement) speak(announcement.announcement);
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
  speak(voice.due(trip, first.stepIndex, first.distanceToManeuver)?.announcement ?? 'Starting route.');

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
    if (!finished && !speed && Date.now() - lastFix > 12_000 && !notice.textContent) showNotice('Waiting for your location…');
  }, 4000);
}

