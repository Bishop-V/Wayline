import { formatRoundedDistance } from './distance-units';
import { decodeLine } from './motis';
import type { Journey, RouteOptions } from './motis';
import { loadBrowseTerms, parseBrowseQuery, searchPlaces } from './place-search';
import { browseCandidates, categories, cuisineTerms, kindLabel, normalize, osmFeature, unansweredBrowse } from './places';
import type { BrowseQuery, Place, Point } from './places';
import { poiIcon } from './poi-symbols';
import {
  buildRouteLine, defaultCorridorMetres, formatAheadLabel, formatDetourLabel, rankPlacesAlongRoute,
  routeCorridorBounds, routeOffsets, routeSearchChips, routeSearchChipsForMode, sliceRouteFrom,
} from './route-search-core';
import type { RoutePlaceMatch, RoutePoint } from './route-search-core';
import { withScrollArrows } from './scroll-arrows';
import { action, element, icon, iconAction } from './ui';
import { valhallaRoutes, valhallaServes } from './valhalla';
import type { StreetMode } from './valhalla';

export type RouteDetourContext = {
  mode: StreetMode;
  origin: Point;
  destinations: readonly Point[];
  baseDuration: number;
  baseDistance: number;
  options?: RouteOptions;
  /** Number of already-completed legs skipped in `destinations` (during navigation). */
  legOffset?: number;
};

export type AlongRouteInput = {
  query: string;
  points: readonly RoutePoint[];
  fromAlong?: number;
  legEndOffsets?: readonly number[];
  maxOffRouteMetres?: number;
  limit?: number;
  extraPlaces?: readonly Place[];
  detourContext?: RouteDetourContext;
  signal?: AbortSignal;
  onRefine?: (matches: RoutePlaceMatch<Place>[]) => void;
};

const foodAndDrinkKinds = new Set<string>([...categories.food.kinds, ...categories.coffee.kinds, ...categories.bars.kinds, 'ice_cream', 'bakery']);

export function journeyRouteLine(journey: Journey) {
  return buildRouteLine(journey.legs.map((leg) => decodeLine(leg.legGeometry)));
}

function matchesBrowseQuery(place: Place, query: BrowseQuery) {
  const kinds: readonly string[] | undefined = query.category ? categories[query.category].kinds : undefined;
  if (query.kind && place.kind !== query.kind) return false;
  if (kinds && !kinds.includes(place.kind)) return false;
  if (query.cuisine && !cuisineTerms(place.cuisine).includes(query.cuisine)
    && !(foodAndDrinkKinds.has(place.kind) && ` ${normalize(place.name)} `.includes(` ${query.cuisine} `))) {
    return false;
  }
  return true;
}

function deduplicatePlaces(places: readonly Place[]) {
  const unique = new Map<string, Place>();
  for (const place of places) {
    const key = osmFeature(place) ?? place.id;
    if (!unique.has(key)) unique.set(key, place);
  }
  return [...unique.values()];
}

/**
 * Asks Valhalla for the real added detour (time and distance) of the top geometric candidates.
 * Falls back quietly to the geometric ranking if Valhalla is unavailable or a request fails.
 */
export async function refineDetoursWithValhalla(
  matches: readonly RoutePlaceMatch<Place>[],
  context: RouteDetourContext,
  signal?: AbortSignal,
  maxRefined = 5,
): Promise<RoutePlaceMatch<Place>[]> {
  if (!matches.length || !context.destinations.length || signal?.aborted) return [...matches];
  if (!await valhallaServes(context.mode)) return [...matches];
  if (signal?.aborted) return [...matches];

  const head = matches.slice(0, maxRefined);
  const tail = matches.slice(maxRefined);
  const refined = await Promise.all(head.map(async (match) => {
    const destinations = [...context.destinations];
    const insertAt = Math.max(0, Math.min(destinations.length, match.legIndex - (context.legOffset ?? 0)));
    destinations.splice(insertAt, 0, match.place.point);
    try {
      const [route] = await valhallaRoutes({
        points: [context.origin, ...destinations],
        mode: context.mode,
        options: context.options,
        alternates: false,
      }, signal);
      if (!route) return match;
      return {
        ...match,
        detourSeconds: Math.max(0, Math.round(route.duration - context.baseDuration)),
        detourMetres: Math.max(0, Math.round(route.distance - context.baseDistance)),
      };
    } catch {
      return match;
    }
  }));

  if (signal?.aborted) return [...matches];
  refined.sort((a, b) =>
    (a.detourSeconds ?? Infinity) - (b.detourSeconds ?? Infinity)
    || a.detourMetres - b.detourMetres
    || a.ahead - b.ahead);
  return [...refined, ...tail];
}

/**
 * Finds matching places along a route (from `fromAlong` onwards) using Wayline's existing place
 * data and map-tile places, ranked nearest-detour first. Fails when the place search itself did.
 */
export async function searchAlongRoute(input: AlongRouteInput): Promise<RoutePlaceMatch<Place>[]> {
  const query = input.query.trim();
  if (!query || input.points.length < 2) return [];
  const offsets = routeOffsets(input.points);
  const fromAlong = Math.max(0, input.fromAlong ?? 0);
  const { remaining, remainingLength } = sliceRouteFrom(input.points, offsets, fromAlong);
  if (remaining.length < 2 || remainingLength <= 1) return [];

  const maxOffRouteMetres = input.maxOffRouteMetres ?? defaultCorridorMetres(remainingLength);
  const bounds = routeCorridorBounds(remaining, maxOffRouteMetres);
  if (!bounds) return [];
  const midpoint = remaining[Math.floor(remaining.length / 2)];
  const extraPlaces = input.extraPlaces ?? [];

  const chip = routeSearchChips.find((item) => normalize(item.query) === normalize(query) || normalize(item.label) === normalize(query));
  const terms = await loadBrowseTerms();
  if (input.signal?.aborted) return [];
  const browse: BrowseQuery | undefined = chip
    ? { ...(chip.kind ? { kind: chip.kind } : {}), ...(chip.category ? { category: chip.category } : {}) }
    : parseBrowseQuery(query, terms);

  let candidates: Place[];
  if (browse) {
    const indexed = await browseCandidates(browse, midpoint, { bounds }).catch(() => unansweredBrowse);
    const fromMap = extraPlaces.filter((place) => matchesBrowseQuery(place, browse));
    // Places already on the map can still help, but with none of those either, nothing is known about the route.
    if (indexed === unansweredBrowse && !fromMap.length && !input.signal?.aborted) throw new Error('The place search did not answer.');
    candidates = deduplicatePlaces([...indexed, ...fromMap]);
  } else {
    candidates = deduplicatePlaces(await searchPlaces(query, midpoint, [...extraPlaces], 100, bounds).catch(() => []));
  }
  if (input.signal?.aborted) return [];

  const matches = rankPlacesAlongRoute(candidates, input.points, {
    fromAlong,
    maxOffRouteMetres,
    limit: input.limit ?? 15,
    legEndOffsets: input.legEndOffsets,
  });

  if (input.detourContext && input.onRefine && matches.length) {
    const onRefine = input.onRefine;
    void refineDetoursWithValhalla(matches, input.detourContext, input.signal).then((updated) => {
      if (!input.signal?.aborted) onRefine(updated);
    });
  }

  return matches;
}

export type RouteSearchPanelOptions = {
  route: () => {
    points: readonly RoutePoint[];
    fromAlong?: number;
    legEndOffsets?: readonly number[];
    detourContext?: RouteDetourContext;
  } | undefined;
  mapPlaces?: () => Place[];
  mode?: () => string | undefined;
  addStop: (match: RoutePlaceMatch<Place>) => void;
  canAddStop?: () => boolean;
  onResults?: (places: Place[]) => void;
  onClose?: () => void;
  title?: string;
};

export function createRouteSearchPanel(container: HTMLElement, options: RouteSearchPanelOptions) {
  let activeQuery = '';
  let activeChipId = '';
  let currentMatches: RoutePlaceMatch<Place>[] = [];
  let controller: AbortController | undefined;

  const header = element('div', 'route-along-header');
  header.append(element('h2', '', options.title ?? 'Search along route'));
  if (options.onClose) {
    header.append(iconAction('x', 'Close search along route', options.onClose, 'icon-button route-along-close'));
  }

  const form = element('form', 'route-along-form');
  form.setAttribute('role', 'search');
  form.setAttribute('aria-label', 'Along route');
  const input = element('input', 'route-along-input');
  input.type = 'search';
  input.placeholder = 'Search along route';
  input.setAttribute('aria-label', 'Search places along route');
  input.autocomplete = 'off';
  const clearButton = iconAction('x', 'Clear search along route', () => { clear(); focusInput(); }, 'icon-button route-along-clear');
  clearButton.hidden = true;
  const submit = element('button', 'icon-button route-along-submit');
  submit.type = 'submit';
  submit.setAttribute('aria-label', 'Search along route');
  submit.append(icon('search'));
  form.append(input, clearButton, submit);

  const chips = element('div', 'route-along-chips chip-list');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Quick stops along route');
  const chipButtons = new Map<string, HTMLButtonElement>();
  for (const chip of routeSearchChips) {
    const button = element('button', 'route-along-chip');
    button.type = 'button';
    button.dataset.routeChip = chip.id;
    button.setAttribute('aria-pressed', 'false');
    button.append(icon(chip.icon), document.createTextNode(chip.label));
    button.addEventListener('click', () => {
      if (activeChipId === chip.id) {
        clear();
        return;
      }
      activeChipId = chip.id;
      input.value = chip.label;
      syncChips();
      void run(chip.query);
    });
    chipButtons.set(chip.id, button);
    chips.append(button);
  }

  const status = element('p', 'muted route-along-status');
  status.setAttribute('role', 'status');
  const list = element('ul', 'result-list route-along-results');
  list.setAttribute('aria-label', 'Places along route');
  list.hidden = true;

  const bar = element('div', 'route-along-bar');
  bar.append(form, withScrollArrows(chips, 'quick stops'));
  // Only shown when the results stand in for the route choices.
  const back = action('Back to routes', 'arrow-left', () => { clear(); focusInput(); }, 'text-button route-along-back');
  container.replaceChildren(header, bar, back, status, list);

  function syncChips() {
    const activeMode = options.mode?.() ?? options.route()?.detourContext?.mode;
    const allowed = new Set(routeSearchChipsForMode(activeMode).map((chip) => chip.id));
    for (const [id, button] of chipButtons) {
      button.hidden = !allowed.has(id);
      button.setAttribute('aria-pressed', String(id === activeChipId));
    }
    clearButton.hidden = !activeQuery && !input.value;
  }
  syncChips();

  function renderMatches(matches: RoutePlaceMatch<Place>[]) {
    currentMatches = matches;
    list.replaceChildren();
    list.hidden = !matches.length;
    const canAdd = options.canAddStop ? options.canAddStop() : true;
    for (const match of matches) {
      const item = element('li', 'route-along-item');
      const row = element('button', 'result-row route-along-row');
      row.type = 'button';
      row.disabled = !canAdd;
      const badge = element('span', 'result-icon');
      badge.append(poiIcon(match.place));
      const label = element('span', 'result-label');
      label.append(element('strong', '', match.place.name));
      const details = [kindLabel(match.place), match.place.address || match.place.area].filter(Boolean).join(' · ');
      if (details) label.append(element('small', '', details));
      label.append(element('small', 'route-along-detour', formatAheadLabel(match.ahead, formatRoundedDistance)
        + ' · ' + formatDetourLabel(match, formatRoundedDistance)));
      const addLabel = element('span', 'route-along-add');
      addLabel.append(icon('plus'), document.createTextNode('Add stop'));
      row.append(badge, label, addLabel);
      row.addEventListener('click', () => options.addStop(match));
      item.append(row);
      list.append(item);
    }
    if (!canAdd && matches.length) {
      status.textContent = 'You can add up to nine destinations.';
    }
    options.onResults?.(matches.map((match) => match.place));
    syncChips();
  }

  async function run(query: string) {
    const trimmed = query.trim();
    controller?.abort();
    if (!trimmed) {
      clear();
      return;
    }
    const route = options.route();
    if (!route) {
      clear();
      return;
    }
    activeQuery = trimmed;
    const nextController = new AbortController();
    controller = nextController;
    status.textContent = 'Searching along route…';
    syncChips();
    try {
      const matches = await searchAlongRoute({
        query: trimmed,
        points: route.points,
        fromAlong: route.fromAlong,
        legEndOffsets: route.legEndOffsets,
        extraPlaces: options.mapPlaces?.(),
        detourContext: route.detourContext,
        signal: nextController.signal,
        onRefine(refined) {
          if (controller !== nextController) return;
          renderMatches(refined);
        },
      });
      if (controller !== nextController || nextController.signal.aborted) return;
      status.textContent = matches.length ? '' : 'No matching places found along this route.';
      renderMatches(matches);
    } catch {
      if (controller === nextController && !nextController.signal.aborted) {
        status.textContent = 'Could not search along this route.';
        renderMatches([]);
      }
    }
  }

  function clear() {
    controller?.abort();
    controller = undefined;
    activeQuery = '';
    activeChipId = '';
    input.value = '';
    status.textContent = '';
    currentMatches = [];
    list.replaceChildren();
    list.hidden = true;
    options.onResults?.([]);
    syncChips();
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const query = input.value.trim();
    const matchedChip = routeSearchChips.find((chip) => normalize(chip.label) === normalize(query) || normalize(chip.query) === normalize(query));
    activeChipId = matchedChip?.id ?? '';
    syncChips();
    void run(query);
  });
  input.addEventListener('input', () => {
    if (!input.value.trim() && activeQuery) clear();
    else clearButton.hidden = !input.value;
  });

  function focusInput() {
    input.focus({ preventScroll: true });
  }

  return {
    clear,
    refresh() {
      syncChips();
      if (activeQuery) void run(activeQuery);
    },
    focusInput,
    /** Puts the search field and its chips after another element, such as over the map, or back above the results. */
    moveBar(after?: Element) {
      (after ?? header).after(bar);
      container.toggleAttribute('data-bar-apart', Boolean(after));
    },
    hasResults: () => currentMatches.length > 0,
  };
}
