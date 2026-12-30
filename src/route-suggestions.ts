// The places offered under the Directions fields: recent and saved ones, then what the typed words find.
import { readMapLink } from './map-links';
import { normalize, parseCoordinates, pin, samePlace } from './places';
import type { Place, Point } from './places';
import { searchPlaces } from './place-search';
import { onMap } from './region';
import type { createRouteStops, Endpoint } from './route-stops';
import { byId } from './ui';

type RouteSuggestionsHost = {
  inputs: Record<Endpoint, HTMLInputElement>;
  endpoints: Partial<Record<Endpoint, Place>>;
  routeStops(): ReturnType<typeof createRouteStops>;
  /** The places chosen for a trip before, newest first, and where to keep them. */
  recent: Place[];
  storeRecent(places: Place[]): void;
  recentSearches(): readonly ({ place: Place } | { query: string })[];
  savedPlaces(): Place[];
  /** Where a search looks from when the other end of the trip is empty. */
  biasPoint(): Point;
  geocodeEverywhere(query: string, center: Point, signal: AbortSignal): { local: Promise<Place[]>; all: Promise<Place[]> };
  renderSuggestions(list: HTMLElement, places: Place[], choose: (place: Place) => void, origin: Point, typed?: string): void;
  deviceLocation(): Promise<Point | undefined>;
  deviceLocationLabel: string;
  isDeviceEndpoint(place?: Place): boolean;
  setEndpoint(side: Endpoint, place: Place): void;
  setStatus(text: string): void;
  resetRoute(): void;
  /** Plans the trip, looking up any stop that was typed but not picked. */
  plan(): void;
  mark(place: Place): void;
};

/** Sets up the suggestion list from its section in index.html. */
export function createRouteSuggestions(host: RouteSuggestionsHost) {
  const { inputs: routeInputs, endpoints } = host;
  const routeSuggestions = byId('route-suggestions');
  const routePlaces = byId('route-place-list');
  const routeLocation = byId<HTMLButtonElement>('route-location');
  const routeSuggestionStatus = byId('route-suggestion-status');
  let recentRoutePlaces = host.recent;
  let currentRouteSuggestions: AbortController | undefined;
  let routeSuggestionSide: Endpoint | undefined;
  let routeSuggestionTimer: number | undefined;

  function closeRouteSuggestions() {
    window.clearTimeout(routeSuggestionTimer);
    currentRouteSuggestions?.abort();
    routeSuggestionSide = undefined;
    routeSuggestions.hidden = true;
    document.documentElement.classList.remove('picking');
  }

  function rememberRoutePlace(place: Place) {
    if (place.kind === 'Coordinates') return;
    recentRoutePlaces = [place, ...recentRoutePlaces.filter((item) => !samePlace(item, place))].slice(0, 8);
    host.storeRecent(recentRoutePlaces);
  }

  function chooseRoutePlace(side: Endpoint, place: Place) {
    if (!onMap(place.point)) {
      host.setStatus('Choose a point on the map.');
      return;
    }
    host.resetRoute();
    closeRouteSuggestions();
    host.setEndpoint(side, place);
    rememberRoutePlace(place);
    if (!host.isDeviceEndpoint(place)) host.mark(place);
    const next = host.routeStops().sides().find((endpoint) => !routeInputs[endpoint].value.trim());
    host.setStatus('');
    if (next) routeInputs[next].focus();
    else host.plan();
  }

  function showRouteSuggestions(side: Endpoint) {
    closeRouteSuggestions();
    routeSuggestionSide = side;
    if (host.routeStops().list.length === 1) byId('route-endpoints').append(routeSuggestions);
    else host.routeStops().row(side).after(routeSuggestions);
    routeSuggestions.hidden = false;
    document.documentElement.classList.add('picking');
    const query = endpoints[side] ? '' : routeInputs[side].value.trim();
    routeLocation.hidden = host.routeStops().sides().some((endpoint) => endpoint !== side && host.isDeviceEndpoint(endpoints[endpoint]));
    routeLocation.disabled = false;
    routeSuggestionStatus.textContent = '';
    const controller = new AbortController();
    currentRouteSuggestions = controller;
    const { signal } = controller;
    const sides = host.routeStops().sides();
    const index = sides.indexOf(side);
    const other = endpoints[sides[index - 1]] ?? endpoints[sides[index + 1]];
    const center = other?.point ?? host.biasPoint();
    const recents = [...recentRoutePlaces, ...host.recentSearches().flatMap((entry) => 'place' in entry ? [entry.place] : [])];
    const matchingRecents = query ? recents.filter((place) => normalize([place.name, place.address].filter(Boolean).join(' ')).includes(normalize(query))) : recents;
    const showPlaces = (places: Place[], searching = false) => {
      if (signal.aborted) return;
      const matches: Place[] = [];
      for (const place of [...matchingRecents, ...places]) {
        if (place.kind !== 'Coordinates' && !onMap(place.point)) continue;
        if (!matches.some((item) => samePlace(item, place))) matches.push(place);
      }
      const suggestions = matches.slice(0, 8);
      host.renderSuggestions(routePlaces, suggestions, (place) => chooseRoutePlace(side, place), center, query);
      routeSuggestionStatus.textContent = suggestions.length || !query ? '' : searching ? 'Searching…' : 'No matching places.';
    };
    if (!query) {
      showPlaces(host.savedPlaces());
      return;
    }
    showPlaces([], true);
    // A pasted link is read here and sent nowhere.
    const link = readMapLink(query);
    if (link && 'problem' in link) {
      routeSuggestionStatus.textContent = link.problem;
      return;
    }
    if (link && 'search' in link) {
      routeInputs[side].value = link.search;
      routeInputs[side].dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    const coordinates = link ? pin(link.point) : parseCoordinates(query);
    if (coordinates) {
      showPlaces([coordinates]);
      return;
    }
    routeSuggestionTimer = window.setTimeout(async () => {
      try {
        const remote = query.length >= 3 ? host.geocodeEverywhere(query, center, signal) : undefined;
        let found = await searchPlaces(query, center, [], 8);
        for (const answers of remote ? [remote.local, remote.all] : []) {
          showPlaces(found, true);
          const matches = await answers;
          if (signal.aborted) return;
          if (matches.length) found = await searchPlaces(query, center, matches, 8);
        }
        showPlaces(found);
      } catch {
        if (!signal.aborted) routeSuggestionStatus.textContent = 'Place suggestions are unavailable.';
      }
    }, 140);
  }

  function bindRouteInput(side: Endpoint) {
    const input = routeInputs[side];
    input.addEventListener('focus', () => {
      showRouteSuggestions(side);
    });
    input.addEventListener('click', () => {
      if (routeSuggestionSide !== side) showRouteSuggestions(side);
    });
    host.routeStops().row(side).querySelector('.route-search')!.addEventListener('click', () => {
      input.focus();
      if (routeSuggestionSide !== side) showRouteSuggestions(side);
    });
    input.addEventListener('input', () => {
      delete endpoints[side];
      host.resetRoute();
      host.setStatus('');
      showRouteSuggestions(side);
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        // Enter goes on to the next empty stop, and plans once there is none.
        event.preventDefault();
        const next = host.routeStops().sides().find((endpoint) => !routeInputs[endpoint].value.trim());
        if (next) routeInputs[next].focus();
        else host.plan();
        return;
      }
      if (event.key !== 'ArrowDown' || routeSuggestions.hidden) return;
      const next = routeLocation.hidden ? routePlaces.querySelector('button') : routeLocation;
      if (!next) return;
      event.preventDefault();
      next.focus();
    });
  }
  // The list covers the rest of the panel, so moving on to anything else in it, as with Tab, puts the list away. A
  // press on the map picks a point for the field instead.
  // Closing moves what's below the list. A press that takes the focus away waits for its release, so it
  // still lands on what was under the pointer.
  let pressed = false;
  byId('view-route').addEventListener('pointerdown', () => {
    pressed = true;
    const released = () => {
      pressed = false;
      window.removeEventListener('pointerup', released);
      window.removeEventListener('pointercancel', released);
    };
    window.addEventListener('pointerup', released);
    window.addEventListener('pointercancel', released);
  });
  byId('view-route').addEventListener('focusout', ({ relatedTarget }) => {
    if (!routeSuggestionSide || !(relatedTarget instanceof HTMLElement)) return;
    if (relatedTarget.closest('#route-endpoints, .maplibregl-map')) return;
    if (!pressed) return closeRouteSuggestions();
    const side = routeSuggestionSide;
    // After the click that follows the release, unless another field's list has opened by then.
    const later = () => {
      window.removeEventListener('pointerup', later);
      window.removeEventListener('pointercancel', later);
      window.setTimeout(() => {
        // Not when the focus has come back to a field, whose list this is by then.
        if (routeSuggestionSide === side && !document.activeElement?.closest('#route-endpoints')) closeRouteSuggestions();
      });
    };
    window.addEventListener('pointerup', later);
    window.addEventListener('pointercancel', later);
  });
  routeLocation.addEventListener('click', async () => {
    const side = routeSuggestionSide;
    const signal = currentRouteSuggestions?.signal;
    if (!side || !signal) return;
    routeLocation.disabled = true;
    try {
      const point = await host.deviceLocation();
      if (signal.aborted) return;
      if (point) chooseRoutePlace(side, pin(point, host.deviceLocationLabel));
      else routeSuggestionStatus.textContent = 'Could not find your location on the map.';
    } finally {
      if (!signal.aborted) routeLocation.disabled = false;
    }
  });

  return {
    close: closeRouteSuggestions,
    remember: rememberRoutePlace,
    choose: chooseRoutePlace,
    bind: bindRouteInput,
    /** The field whose suggestions are showing. */
    side: () => routeSuggestionSide,
  };
}
