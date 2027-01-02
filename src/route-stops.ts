// The directions form's starting point and destinations: adding, removing, reordering and reversing stops,
// keeping the mode-specific options and transit restrictions in step.
import type { Mode, ModeChoice } from './motis';
import type { Place } from './places';
import { setControlLabel } from './ui';

export type Destination = 'to' | `stop-${number}`;
export type Endpoint = 'from' | Destination;
export type RouteFieldValue = { text: string; place?: Place };

export const maxDestinations = 9;

export type RouteStopsHost = {
  /** The form's starting point and destination inputs, kept in sync as stops are added or removed. */
  inputs: Record<Endpoint, HTMLInputElement>;
  /** The chosen place for each stop, kept in sync as stops are moved or removed. */
  endpoints: Partial<Record<Endpoint, Place>>;
  /** The currently selected travel mode, or Best for the best of them all. */
  mode: () => ModeChoice;
  /** Whether biking hill-avoidance preferences are available. */
  cyclingElevation: () => boolean;
  /** Closes the directions search suggestions dropdown. */
  closeSuggestions: () => void;
  /** Resets the current route plan and results. */
  resetRoute: () => void;
  /** Clears the directions status message outside the form. */
  clearStatus: () => void;
  /** Runs the route planner if the form is valid and every stop has a place. */
  planSelectedEndpoints: () => void;
  /** Attaches input and suggestion handlers to a newly created stop input. */
  bindInput: (side: Endpoint) => void;
  /** Stores a place into a stop field, formatting its name and updating the endpoint map. */
  setEndpoint: (side: Endpoint, place: Place) => void;
  /** Adds a chosen place to the recent route places list. */
  rememberPlace: (place: Place) => void;
};

export type RouteStops = {
  readonly list: readonly Destination[];
  sides(): Endpoint[];
  row(side: Endpoint): HTMLDivElement;
  waypointName(side: Endpoint): string;
  fieldValue(side: Endpoint): RouteFieldValue;
  writeField(side: Endpoint, value: RouteFieldValue): void;
  clear(): void;
  update(): void;
  edit(): void;
  move(from: number, to: number): void;
  remove(side: Destination): void;
  add(): void;
  insert(place: Place, insertAt: number): void;
  setCount(count: number): void;
  reverse(): void;
  /** Moves the fields so that the one at `order[i]` comes to position `i`. */
  reorder(order: readonly number[]): void;
  canAdd(): boolean;
};

/** Runs the stops list in the directions form (#route-form in index.html). */
export function createRouteStops(form: HTMLFormElement, host: RouteStopsHost): RouteStops {
  const part = <T extends HTMLElement = HTMLElement>(id: string) => form.querySelector<T>('#' + id)!;
  const destinations = part('route-destinations');
  const addStopButton = part<HTMLButtonElement>('route-add-stop');
  const transit = form.querySelector<HTMLInputElement>('input[value="TRANSIT"]')!;
  const swap = part('swap-route');
  const hint = part('route-stop-hint');
  const stopStatus = part('route-stop-status');
  const transitOptions = part('route-transit-options');
  const avoidGroup = part('route-avoid');
  const stops: Destination[] = ['to'];

  const sides = (): Endpoint[] => ['from', ...stops];
  const row = (side: Endpoint) => host.inputs[side].closest<HTMLDivElement>('.route-row')!;
  const waypointName = (side: Endpoint) => side === 'from' ? 'starting point' :
    side === stops.at(-1) ? 'destination' : 'stop ' + (stops.indexOf(side) + 1);
  const fieldValue = (side: Endpoint): RouteFieldValue => ({ text: host.inputs[side].value, place: host.endpoints[side] });
  const canAdd = () => host.mode() !== 'TRANSIT' && stops.length < maxDestinations;

  function writeField(side: Endpoint, { text, place }: RouteFieldValue) {
    host.inputs[side].value = text;
    if (place) host.endpoints[side] = place;
    else delete host.endpoints[side];
  }

  function clear() {
    for (const side of sides()) {
      delete host.endpoints[side];
      host.inputs[side].value = '';
    }
  }

  function update() {
    const multiple = stops.length > 1;
    setControlLabel(swap, multiple ? 'Reverse order of destinations' : 'Reverse starting point and destination');
    transit.disabled = multiple;
    transit.closest('label')!.title = multiple ? 'Transit supports one destination' : 'Transit';
    const currentMode = host.mode();
    // Transit plans one destination, so there's nothing to add one with, as on Google Maps.
    addStopButton.hidden = currentMode === 'TRANSIT';
    addStopButton.disabled = !canAdd();
    hint.textContent = stops.length >= maxDestinations ? 'You can add up to nine destinations.' : '';
    hint.hidden = !hint.textContent;
    stops.forEach((side, index) => {
      const stopRow = row(side);
      const destination = index === stops.length - 1;
      const label = waypointName(side);
      stopRow.classList.toggle('route-intermediate', !destination);
      stopRow.querySelector<HTMLElement>('.route-waypoint')!.dataset.number = String(index + 1);
      stopRow.querySelector('label')!.textContent = destination && !multiple ? 'To' : label;
      host.inputs[side].placeholder = 'Choose ' + label + ', or click map';
      stopRow.querySelector('.route-search')!.setAttribute('aria-label', 'Search for ' + label);
      const reorder = stopRow.querySelector<HTMLButtonElement>('.route-reorder')!;
      reorder.setAttribute('aria-label', 'Reorder ' + label);
      const removeButton = stopRow.querySelector<HTMLButtonElement>('.route-remove')!;
      setControlLabel(removeButton, 'Remove this destination');
      removeButton.hidden = !multiple;
    });
    transitOptions.hidden = currentMode !== 'TRANSIT';
    avoidGroup.hidden = currentMode === 'TRANSIT' || currentMode === 'BEST';
    for (const label of avoidGroup.querySelectorAll<HTMLLabelElement>('[data-avoid-mode]')) {
      label.hidden = label.dataset.avoidMode !== currentMode;
      label.querySelector('input')!.disabled = label.hidden;
    }
    part('route-preferences').hidden = currentMode === 'BEST';
    const preferenceModes: [string, ModeChoice[]][] = [
      ['transit', ['TRANSIT']], ['accessible', ['TRANSIT', 'WALK']], ['bike', host.cyclingElevation() ? ['BIKE'] : []], ['drive', ['CAR']],
    ];
    for (const [preference, modes] of preferenceModes) {
      for (const label of form.querySelectorAll<HTMLLabelElement>('[data-' + preference + '-preference]')) {
        label.hidden = !modes.includes(currentMode);
        label.querySelector('input')!.disabled = label.hidden;
      }
    }
    if (!form.querySelector('[name="route-preference"]:checked:not(:disabled)')) {
      form.querySelector<HTMLInputElement>('[name="route-preference"][value="recommended"]')!.checked = true;
    }
  }

  function edit() {
    host.closeSuggestions();
    host.resetRoute();
    host.clearStatus();
    update();
  }

  function move(from: number, to: number) {
    const allSides = sides();
    if (from === to || to < 0 || to >= allSides.length) return;
    const values = allSides.map(fieldValue);
    const [moved] = values.splice(from, 1);
    values.splice(to, 0, moved);
    allSides.forEach((side, index) => writeField(side, values[index]));
    edit();
    row(allSides[to]).querySelector<HTMLButtonElement>('.route-reorder')!.focus({ preventScroll: true });
    stopStatus.textContent = (moved.text || 'Stop') + ' moved to position ' + (to + 1) + '.';
    host.planSelectedEndpoints();
  }

  function remove(side: Destination) {
    if (stops.length === 1) return;
    const index = stops.indexOf(side);
    const values = stops.slice(index + 1).map(fieldValue);
    stops.slice(index).forEach((endpoint, offset) => {
      if (values[offset]) writeField(endpoint, values[offset]);
    });
    const last = stops.pop()!;
    row(last).remove();
    delete host.inputs[last];
    delete host.endpoints[last];
    edit();
    const remaining = stops[Math.min(index, stops.length - 1)];
    if (stops.length > 1) row(remaining).querySelector<HTMLButtonElement>('.route-remove')!.focus();
    else addStopButton.focus();
    stopStatus.textContent = 'Stop removed.';
    host.planSelectedEndpoints();
  }

  function bind(side: Endpoint) {
    const stopRow = row(side);
    const handle = stopRow.querySelector<HTMLButtonElement>('.route-reorder')!;
    if (side !== 'from') stopRow.querySelector('.route-remove')!.addEventListener('click', () => remove(side));
    handle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      const index = sides().indexOf(side);
      move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
    });
    const rowAt = (event: PointerEvent) => document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-route-stop]');
    let dropTarget: Element | null | undefined;
    const showTarget = (target?: Element | null) => {
      dropTarget?.classList.remove('route-drop-target');
      dropTarget = target === stopRow ? undefined : target;
      dropTarget?.classList.add('route-drop-target');
    };
    handle.addEventListener('pointerdown', (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      host.closeSuggestions();
      handle.setPointerCapture(event.pointerId);
    });
    handle.addEventListener('pointermove', (event) => {
      if (handle.hasPointerCapture(event.pointerId)) showTarget(rowAt(event));
    });
    handle.addEventListener('pointerup', (event) => {
      if (!handle.hasPointerCapture(event.pointerId)) return;
      const target = rowAt(event);
      const allSides = sides();
      const index = allSides.findIndex((endpoint) => row(endpoint) === target);
      move(allSides.indexOf(side), index);
    });
    handle.addEventListener('lostpointercapture', () => showTarget());
  }

  function append() {
    const side: Destination = `stop-${stops.length}`;
    const stopRow = row('to').cloneNode(true) as HTMLElement;
    const input = stopRow.querySelector('input')!;
    input.id = 'route-' + side;
    input.value = '';
    stopRow.querySelector('label')!.htmlFor = input.id;
    destinations.append(stopRow);
    stops.push(side);
    host.inputs[side] = input;
    host.bindInput(side);
    bind(side);
  }

  function add() {
    if (addStopButton.disabled) return;
    append();
    edit();
    host.inputs[stops.at(-1)!].focus();
  }

  function insert(place: Place, insertAt: number) {
    if (!canAdd()) return;
    append();
    const allSides = sides();
    const values = allSides.map(fieldValue);
    values.pop();
    const index = Math.max(1, Math.min(values.length, insertAt));
    values.splice(index, 0, { text: '', place });
    allSides.forEach((side, position) => {
      const entry = values[position];
      if (position === index && entry.place) host.setEndpoint(side, entry.place);
      else writeField(side, entry);
    });
    host.rememberPlace(place);
    edit();
    stopStatus.textContent = place.name + ' added as a stop.';
    host.planSelectedEndpoints();
  }

  function setCount(count: number) {
    clear();
    while (stops.length > Math.max(1, count)) {
      const last = stops.pop()!;
      row(last).remove();
      delete host.inputs[last];
      delete host.endpoints[last];
    }
    while (stops.length < Math.min(count, maxDestinations)) append();
  }

  function reorder(order: readonly number[]) {
    const allSides = sides();
    if (order.length !== allSides.length) return;
    const values = allSides.map(fieldValue);
    allSides.forEach((side, index) => writeField(side, values[order[index]]));
    edit();
    host.planSelectedEndpoints();
  }

  function reverse() {
    reorder(sides().map((_, index, all) => all.length - 1 - index));
  }

  bind('from');
  bind('to');
  addStopButton.addEventListener('click', add);
  swap.addEventListener('click', reverse);

  return {
    get list() { return stops; },
    sides,
    row,
    waypointName,
    fieldValue,
    writeField,
    clear,
    update,
    edit,
    move,
    remove,
    add,
    insert,
    setCount,
    reverse,
    reorder,
    canAdd,
  };
}
