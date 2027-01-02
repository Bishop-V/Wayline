// The directions panel: planning a trip across modes, caching mode tab times, listing route choices,
// showing step-by-step details and starting navigation.
import type { MapView } from './map-renderer';
import { readMapLink } from './map-links';
import { bestTrips, createModeTimes, noTripReason, showModeTime, travelModes } from './mode-times';
import { geocodeTrip, hasRouteElevation, journeyMode, PlannerUnavailable } from './motis';
import type { Journey, Mode, RouteOptions, RouteTiming } from './motis';
import { canNavigate, startNavigation, stopNavigation } from './navigation-start';
import { parseCoordinates, pin } from './places';
import type { BrowseQuery, Place } from './places';
import { avoidFor, parseAvoid } from './route-avoid';
import type { RenderTime } from './trip-clock';
import { createJourneyCard, renderCyclingElevation, renderJourneyDetail, routeNames, transitCredit } from './route-presentation';
import type { Endpoint } from './route-stops';
import { savedTurnsButton } from './saved-turns';
import type { StopOrder, StopOrderServices } from './stop-order';
import { action, element, message } from './ui';
import { valhallaServes as defaultValhallaServes } from './valhalla';

const destinationSearches: [label: string, icon: string, search: BrowseQuery][] = [
  ['Restaurants', 'utensils', { category: 'food' }], ['Coffee', 'coffee', { category: 'coffee' }],
  ['Hotels', 'bed-double', { category: 'hotels' }], ['Parking', 'circle-parking', { kind: 'parking' }],
];

/** How long the Best list waits for a slow planner once it has been asked, in milliseconds. */
const bestWait = 5000;

export type DirectionsPanelHost = {
  /** The sidebar's scrollable body that wraps the directions view. */
  scrollContainer: HTMLElement;
  /** The map, once it has loaded. */
  map: () => MapView | undefined;
  /** True when the directions view is currently open. */
  isRouteView: () => boolean;
  /** The active travel mode, or while Best is chosen, that of the chosen trip. */
  mode: () => Mode;
  /** Whether Best is chosen, which lists the best trip of each mode. */
  best?: () => boolean;
  /** The stops manager's inputs, endpoints, list and update helpers. */
  inputs: Record<Endpoint, HTMLInputElement>;
  endpoints: Partial<Record<Endpoint, Place>>;
  sides: () => Endpoint[];
  destination: () => Endpoint;
  waypointName: (side: Endpoint) => string;
  updateStops: () => void;
  /** Closes the directions search suggestions dropdown. */
  closeSuggestions: () => void;
  /** Clears any pending device-origin lookup. */
  clearPendingOrigin: () => void;
  /** Clears and refreshes the search-along-route panel. */
  clearAlong: () => void;
  refreshAlong: () => void;
  /** The currently chosen journey on the map, if any. */
  activeJourney: () => Journey | undefined;
  setActiveJourney: (journey: Journey | undefined) => void;
  /** Clears the selected place card when a journey is chosen. */
  clearSelectedPlace: () => void;
  /** Draws the active journey and alternatives on the map. */
  drawJourney: () => void;
  /** Redraws search pins after navigation ends. */
  syncResultPins: () => void;
  /** Formats a timestamp for the trip's starting time zone. */
  time: (value: string) => string;
  /** Renders a live-updating trip time element. */
  routeTime: RenderTime;
  /** Sets the trip clock's time zone for a point. */
  useZoneAt: (point: [number, number]) => void | Promise<void>;
  /** Converts a datetime-local form value to a UTC instant using the trip clock. */
  instant: (value: string) => string;
  /** The map centre used to bias geocoding and default the trip time zone. */
  biasPoint: () => [number, number];
  /** Stores a resolved place into a stop field. */
  setEndpoint: (side: Endpoint, place: Place) => void;
  /** Records a place in recent route places. */
  rememberPlace: (place: Place) => void;
  /** Searches local/world places matching a query near a point. */
  searchPlaces: (query: string, center: [number, number], matches: Place[], limit: number) => Promise<Place[]>;
  /** Geocodes an address string near a point; defaults to `geocodeTrip`. */
  geocode?: (query: string, center: [number, number], signal: AbortSignal) => Promise<Place[]>;
  /** Checks whether Valhalla serves a street mode; defaults to the app's Valhalla check. */
  valhallaServes?: (travelMode: Mode) => Promise<boolean>;
  /** Returns a coverage error if the points fall outside MOTIS routing coverage. */
  coverageProblem: (points: [number, number][], travelMode: Mode) => Error | undefined;
  /** Calls the routing backend for one mode and schedule. */
  planRoute: (places: Place[], travelMode: Mode, schedule: RouteTiming, signal: AbortSignal, options: RouteOptions) => Promise<Journey[]>;
  /** Downloads a journey as GPX. */
  saveJourney: (journey: Journey, currentMode: Mode) => void;
  /** Lists places of a kind around a place, leaving the directions as they are. */
  searchNear?: (place: Place, search: BrowseQuery) => void;
  /** Moves the fields so that the one at `order[i]` comes to position `i`, and plans the route again. */
  reorderStops?: (order: readonly number[]) => void;
  /** Finds and measures orders of stops; defaults to this site's server. */
  stopOrder?: StopOrderServices;
  /** Opens the share dialog for the current directions. */
  share: (button: HTMLButtonElement) => void;
  /** A link to the trip being looked at, with every stop as a spot, so that it reads the same later. */
  tripLink?: () => string | undefined;
};

export type DirectionsPanel = {
  readonly planning: boolean;
  readonly alternatives: Journey[];
  readonly cyclingElevation: boolean;
  choose(journey: Journey, details?: boolean): void;
  returnToList(): void;
  /** Gives up a quickest order still being looked for. */
  cancelStopOrder(): void;
  reset(): void;
  planSelectedEndpoints(): boolean;
  run(): Promise<void>;
  renderJourneys(journeys: Journey[], currentMode: Mode, scheduled: boolean, best?: boolean): void;
};

/** Runs the directions panel inside #view-route in index.html. */
export function createDirectionsPanel(panel: HTMLElement, host: DirectionsPanelHost): DirectionsPanel {
  const part = <T extends HTMLElement = HTMLElement>(id: string) => panel.querySelector<T>('#' + id)!;
  const form = part<HTMLFormElement>('route-form');
  const timingSelect = part<HTMLSelectElement>('route-timing');
  const dateInput = part<HTMLInputElement>('route-date');
  const status = part('route-status');
  const along = part('route-along');
  const results = part('route-results');
  const detail = part('route-details');
  status.after(savedTurnsButton());
  const geocode = host.geocode ?? geocodeTrip;
  const valhallaServes = host.valhallaServes ?? ((travelMode: Mode) => defaultValhallaServes(travelMode as 'WALK' | 'BIKE' | 'CAR'));

  /** Travel times on the mode tabs for the trip in the form. */
  const modeTimes = createModeTimes<Journey>({ onChange: (travelMode, time) => showModeTime(form, travelMode, time) });
  let currentRoute: AbortController | undefined;
  let routeAlternatives: Journey[] = [];
  let cyclingElevation = false;
  let chooseJourney: ((journey: Journey, details?: boolean) => void) | undefined;
  let returnToJourneys: (() => void) | undefined;

  const chosenAvoid = () => parseAvoid([...form.querySelectorAll<HTMLInputElement>('input[name="avoid"]:checked')]
    .map(({ value }) => value));

  /** The options a mode plans with; other tabs use each mode's default preference. */
  function routeOptionsFor(travelMode: Mode, preference: RouteOptions['preference'] = 'recommended'): RouteOptions {
    // Read checked boxes even while their group is hidden, so other tabs keep the saved choices.
    const checked = (name: string) => [...form.querySelectorAll<HTMLInputElement>('input[name="' + name + '"]:checked')]
      .map((input) => input.value);
    const avoid = avoidFor(travelMode, chosenAvoid());
    return {
      transitServices: checked('transit-service'),
      preference,
      ...(avoid.length ? { avoid } : {}),
    };
  }

  const orderBox = panel.querySelector<HTMLElement>('#route-order');
  let stopOrder: StopOrder | undefined;
  let stopOrderAsked = false;

  async function loadStopOrder(box: HTMLElement, reorder: (order: readonly number[]) => void) {
    const { createStopOrder, siteStopOrders } = await import('./stop-order');
    stopOrder = createStopOrder(box, {
      ...(host.stopOrder ?? siteStopOrders),
      points: () => host.sides().map((side) => host.endpoints[side]?.point),
      settings: () => JSON.stringify([
        form.querySelector<HTMLInputElement>('input[name="mode"]:checked')?.value,
        chosenAvoid(), new FormData(form).get('route-preference'),
      ]),
      mode: host.mode,
      options: (travelMode) => routeOptionsFor(travelMode,
        (new FormData(form).get('route-preference') ?? 'recommended') as RouteOptions['preference']),
      reorder,
      open: () => host.isRouteView() && !form.hidden,
      reveal: (shown) => {
        // From the top, so the stops are read by name in their new order, and no further down than the text needs.
        host.scrollContainer.scrollTop = 0;
        shown.scrollIntoView?.({ block: 'nearest' });
      },
    });
    stopOrder.refresh();
  }

  /** The quickest order button, whose code is only fetched once a trip has two stops before its last one. */
  function refreshStopOrder() {
    if (stopOrder) return stopOrder.refresh();
    if (stopOrderAsked || host.sides().length < 4) return;
    if (!orderBox || !host.reorderStops) return;
    stopOrderAsked = true;
    // Left to be asked for again if the connection dropped.
    void loadStopOrder(orderBox, host.reorderStops).catch(() => { stopOrderAsked = false; });
  }

  /** Identifies the trip on the mode tabs: its stops, its time and the options every mode shares. */
  function tripKey() {
    const points = host.sides().map((side) => host.endpoints[side]?.point);
    if (points.some((point) => !point)) return;
    const options = routeOptionsFor('CAR');
    return JSON.stringify([
      points.map((point) => point!.map((value) => value.toFixed(6))),
      timingSelect.value === 'depart' || timingSelect.value === 'arrive' ? [timingSelect.value, dateInput.value] : 'now',
      options.transitServices, chosenAvoid(),
    ]);
  }

  async function resolveEndpoint(side: Endpoint, signal: AbortSignal) {
    let field = host.inputs[side].value.trim();
    // A pasted link is read here and sent nowhere.
    const link = readMapLink(field);
    const preset = host.endpoints[side] ?? (link && 'point' in link ? pin(link.point) : parseCoordinates(field));
    if (preset) return preset;
    if (link && 'problem' in link) throw new Error(link.problem);
    if (link && 'search' in link) field = link.search;
    const center = host.biasPoint();
    const matches = await geocode(field, center, signal).catch(() => []);
    signal.throwIfAborted();
    const [match] = await host.searchPlaces(field, center, matches, 1);
    if (!match) throw new Error('Could not find the ' + host.waypointName(side) + '. Try an address or a map point.');
    return match;
  }

  function beginNavigation(journey: Journey) {
    stopOrder?.cancel();
    startNavigation(journey, {
      map: host.map,
      time: host.time,
      ended: () => {
        if (host.isRouteView() && host.activeJourney()) host.drawJourney();
        host.syncResultPins();
      },
    });
  }

  /**
   * Plans one mode. Street modes go wherever this server's Valhalla tiles reach, and are held to the
   * region's routing coverage only when MOTIS has to plan them. Transit always asks the server first,
   * because it can send plans on to Transitous beyond the region's own feeds.
   */
  async function planTrip(places: Place[], travelMode: Mode, schedule: RouteTiming, options: RouteOptions, signal: AbortSignal) {
    const streetRouter = travelMode !== 'TRANSIT' && await valhallaServes(travelMode);
    signal.throwIfAborted();
    const outside = streetRouter ? undefined : host.coverageProblem(places.map((place) => place.point), travelMode);
    if (outside && travelMode !== 'TRANSIT') throw outside;
    const result = await host.planRoute(places, travelMode, schedule, signal, options).catch((error) => {
      if (outside && !signal.aborted) throw outside;
      throw error;
    });
    signal.throwIfAborted();
    if (outside && !result.length) throw outside;
    return result;
  }

  function fillModeTimes(key: string, places: Place[], schedule: RouteTiming) {
    // Transit plans one destination, so its tab stays empty for trips with stops.
    const modes = travelModes.filter((travelMode) => travelMode !== 'TRANSIT' || places.length === 2);
    return modeTimes.fill(key, modes, (travelMode, signal) =>
      planTrip(places, travelMode, schedule, routeOptionsFor(travelMode), signal)
        .then((trips) => {
          if (!trips.length) throw new Error(noTripReason(travelMode));
          return trips;
        }));
  }

  /** The best trip of each mode, from what the planners answer in good time. */
  async function planBest(key: string, places: Place[], schedule: RouteTiming, signal: AbortSignal) {
    const answers = fillModeTimes(key, places, schedule);
    const list = () => bestTrips<Journey>(Object.fromEntries(travelModes.map((travelMode) =>
      [travelMode, modeTimes.cached(key, travelMode) ?? []])), schedule.kind === 'arrive').map(({ trip }) => trip);
    let wait: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([answers, new Promise((resolve) => { wait = setTimeout(resolve, bestWait); })]);
    clearTimeout(wait);
    signal.throwIfAborted();
    if (!list().length) await answers;
    signal.throwIfAborted();
    const failure = travelModes.map(modeTimes.failure).find((error) => error instanceof PlannerUnavailable);
    if (!list().length && failure) throw failure;
    if (!list().length) throw host.coverageProblem(places.map((place) => place.point), 'CAR') ?? new Error('No route found between these points.');
    return list();
  }

  /** Kinds of place to look for where the trip ends. */
  function nearDestination(searchNear: NonNullable<DirectionsPanelHost['searchNear']>, place: Place) {
    const near = element('section', 'route-near');
    // A spot picked on the map, or where the person is, has no name to show.
    const named = /\p{L}/u.test(place.name) && !['Dropped pin', 'Your location'].includes(place.name);
    const title = named ? 'Near ' + place.name : 'Near your destination';
    near.setAttribute('aria-label', title);
    near.append(element('h2', '', title));
    const chips = element('div', 'route-along-chips');
    chips.append(...destinationSearches.map(([label, glyph, search]) => action(label, glyph, () => searchNear(place, search), 'route-along-chip')));
    near.append(chips);
    return near;
  }

  /** Saves the calendar file. Says what went wrong, when the time to leave has passed or it can't be saved. */
  async function remindToLeave(journey: Journey) {
    const late = () => Date.parse(journey.startTime) <= Date.now();
    const tooLate = 'It is already time to leave.';
    if (late()) return tooLate;
    const side = host.destination();
    const end = host.endpoints[side];
    // Read at once, before the trip on screen can change.
    const reminder = {
      start: journey.startTime,
      end: journey.endTime,
      // "Your location" says nothing in a calendar, read later and somewhere else.
      destination: end && host.inputs[side].value === 'Your location'
        ? end.point[1].toFixed(5) + ', ' + end.point[0].toFixed(5) : host.inputs[side].value,
      arrival: host.routeTime(journey.endTime, undefined, '', [journey.legs.at(-1)?.to.timeZone]).textContent ?? '',
      link: host.tripLink?.(),
    };
    try {
      // The file writer loads on the first use, so it isn't part of starting up.
      const { saveReminder } = await import('./leave-reminder');
      if (late()) return tooLate;
      saveReminder(reminder);
    } catch {
      return 'The reminder couldn’t be saved. Check your connection and try again.';
    }
  }

  function renderJourneys(journeys: Journey[], currentMode: Mode, scheduled: boolean, best = false) {
    results.replaceChildren();
    refreshStopOrder();
    if (!journeys.length) {
      status.textContent = currentMode === 'TRANSIT'
        ? 'No scheduled trips found. Try a different date, time, or service.'
        : 'No route found between these points.';
      return;
    }
    routeAlternatives = journeys;
    if (currentMode === 'BIKE') {
      cyclingElevation = journeys.some(hasRouteElevation);
      host.updateStops();
    }
    const list = element('ul', 'journeys');
    list.setAttribute('aria-label', 'Route choices');
    const elevation = element('div', 'journey-elevation');
    const shareButton: HTMLButtonElement = action('Share directions', 'share-2', () => void host.share(shareButton), 'text-button route-share');
    results.append(shareButton, list, elevation);
    const credit = transitCredit(journeys);
    if (credit) results.append(credit);
    const end = host.endpoints[host.destination()];
    if (host.searchNear && end) results.append(nearDestination(host.searchNear, end));
    const cards = new Map<Journey, { card: HTMLElement; button: HTMLButtonElement; preview: HTMLElement }>();
    const modeOf = (journey: Journey) => best ? journeyMode(journey) : currentMode;
    const arriveBy = scheduled && timingSelect.value === 'arrive';
    const names = best ? journeys.flatMap((journey) => routeNames([journey], modeOf(journey))) : routeNames(journeys, currentMode);
    let resultsScroll = 0;

    returnToJourneys = () => {
      detail.hidden = true;
      detail.replaceChildren();
      form.hidden = results.hidden = false;
      const active = host.activeJourney();
      along.hidden = !active || modeOf(active) === 'TRANSIT';
      host.scrollContainer.scrollTop = resultsScroll;
      if (active) cards.get(active)?.button.focus({ preventScroll: true });
    };
    const showDetails = (journey: Journey) => {
      if (detail.hidden) resultsScroll = host.scrollContainer.scrollTop;
      host.closeSuggestions();
      stopOrder?.cancel();
      form.hidden = results.hidden = along.hidden = true;
      detail.hidden = false;
      renderJourneyDetail(detail, journey, {
        currentMode: modeOf(journey), name: names[journeys.indexOf(journey)], scheduled, routeTime: host.routeTime,
        origin: host.inputs.from.value,
        destination: host.inputs[host.destination()].value,
        back: () => returnToJourneys?.(),
        download: () => host.saveJourney(journey, modeOf(journey)),
        share: (button) => void host.share(button),
        start: canNavigate(journey) ? () => beginNavigation(journey) : undefined,
        // Once it is time to leave, there is nothing left to be reminded of.
        remind: arriveBy && Date.parse(journey.startTime) > Date.now() ? () => remindToLeave(journey) : undefined,
      });
      host.scrollContainer.scrollTop = 0;
      detail.querySelector('button')?.focus({ preventScroll: true });
    };
    chooseJourney = (journey, details = !detail.hidden) => {
      if (!cards.has(journey)) return;
      host.closeSuggestions();
      for (const [option, { card, button, preview }] of cards) {
        const isSelected = option === journey;
        card.toggleAttribute('data-selected', isSelected);
        button.setAttribute('aria-pressed', String(isSelected));
        preview.hidden = !isSelected;
      }
      host.setActiveJourney(journey);
      host.clearSelectedPlace();
      if (modeOf(journey) === 'BIKE') renderCyclingElevation(elevation, journey);
      else elevation.replaceChildren();
      if (details) showDetails(journey);
      else {
        along.hidden = modeOf(journey) === 'TRANSIT';
        host.refreshAlong();
        if (results.getBoundingClientRect().top > host.scrollContainer.getBoundingClientRect().bottom - 105) {
          host.scrollContainer.scrollTop += results.getBoundingClientRect().top - host.scrollContainer.getBoundingClientRect().top - 84;
        }
      }
      host.drawJourney();
    };
    journeys.forEach((journey, index) => {
      const { card, button, preview } = createJourneyCard(journey, {
        currentMode: modeOf(journey), best, name: names[index], scheduled, number: index + 1, routeTime: host.routeTime,
        choose: (showDetails) => {
          stopOrder?.chose(modeOf(journey));
          chooseJourney?.(journey, showDetails);
        },
        start: canNavigate(journey) ? () => beginNavigation(journey) : undefined,
      });
      cards.set(journey, { card, button, preview });
      list.append(card);
    });
    chooseJourney(journeys[0], false);
    stopOrder?.planned();
  }

  function reset() {
    modeTimes.keep(tripKey());
    stopNavigation();
    host.clearPendingOrigin();
    currentRoute?.abort();
    currentRoute = undefined;
    if (host.activeJourney()) host.map()?.setRoute();
    host.setActiveJourney(undefined);
    routeAlternatives = [];
    chooseJourney = returnToJourneys = undefined;
    along.hidden = true;
    host.clearAlong();
    form.hidden = results.hidden = false;
    detail.hidden = true;
    detail.replaceChildren();
    results.replaceChildren();
    refreshStopOrder();
  }

  async function run() {
    reset();
    host.closeSuggestions();
    const controller = new AbortController();
    currentRoute = controller;
    const currentMode = host.mode();
    status.replaceChildren(element('span', 'loading-circle'), 'Planning route…');
    const data = new FormData(form);
    const preference = (data.get('route-preference') ?? 'recommended') as RouteOptions['preference'];
    const options = routeOptionsFor(currentMode, preference);
    let trip: { key: string; places: Place[]; schedule: RouteTiming } | undefined;
    try {
      const timing = timingSelect.value;
      if (timing === 'depart' || timing === 'arrive') {
        await host.useZoneAt(host.biasPoint());
        if (controller.signal.aborted) return;
      }
      const schedule = timing === 'depart' || timing === 'arrive'
        ? { kind: timing, time: host.instant(dateInput.value) } as const : { kind: 'now' } as const;
      const sides = host.sides();
      const places = await Promise.all(sides.map((side) => resolveEndpoint(side, controller.signal)));
      if (controller.signal.aborted) return;
      await host.useZoneAt(places[0].point);
      if (controller.signal.aborted) return;
      places.forEach((place, index) => {
        host.setEndpoint(sides[index], place);
        host.rememberPlace(place);
      });
      const key = tripKey()!;
      // Trips that leave now are only reused for a short while, because departures move on.
      modeTimes.keep(key, schedule.kind === 'now' ? 90_000 : Infinity);
      trip = { key, places, schedule };
      if (host.best?.()) {
        const trips = await planBest(key, places, schedule, controller.signal);
        status.textContent = '';
        renderJourneys(trips, 'CAR', schedule.kind !== 'now', true);
        return;
      }
      const reusable = preference === 'recommended';
      let result = reusable ? modeTimes.cached(key, currentMode) : undefined;
      if (!result) {
        modeTimes.pending(key, currentMode);
        try {
          result = await planTrip(places, currentMode, schedule, options, controller.signal);
          modeTimes.record(key, currentMode, { trips: result }, reusable);
        } catch (error) {
          modeTimes.record(key, currentMode, controller.signal.aborted ? undefined : { error });
          throw error;
        }
      }
      if (controller.signal.aborted) return;
      status.textContent = '';
      renderJourneys(result, currentMode, schedule.kind !== 'now');
    } catch (error) {
      if (controller.signal.aborted) return;
      status.textContent = message(error);
      if (error instanceof PlannerUnavailable) {
        const retry = element('button', 'text-button', 'Try again');
        retry.type = 'button';
        retry.addEventListener('click', () => void run());
        status.append(retry);
      }
    } finally {
      if (currentRoute === controller) currentRoute = undefined;
      // Only once the chosen mode has its answer, so the other tabs never hold it up.
      if (trip) void fillModeTimes(trip.key, trip.places, trip.schedule);
    }
  }

  function planSelectedEndpoints() {
    if (!host.isRouteView() || !form.checkValidity() || !host.sides().every((side) => host.endpoints[side])) return false;
    void run();
    return true;
  }

  return {
    get planning() { return Boolean(currentRoute); },
    get alternatives() { return routeAlternatives; },
    get cyclingElevation() { return cyclingElevation; },
    choose: (journey, details) => {
      // A route picked on the map.
      stopOrder?.chose(host.best?.() ? journeyMode(journey) : host.mode());
      chooseJourney?.(journey, details);
    },
    cancelStopOrder: () => stopOrder?.cancel(),
    returnToList: () => returnToJourneys?.(),
    reset,
    planSelectedEndpoints,
    run,
    renderJourneys,
  };
}
