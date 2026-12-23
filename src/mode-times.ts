// Travel times shown on the directions mode tabs (Walk, Bike, Transit, Drive), so trips can be
// compared without switching modes. Kept free of DOM and Vite imports so unit tests run in Node.

export type TravelMode = 'WALK' | 'BIKE' | 'TRANSIT' | 'CAR';
export const travelModes: readonly TravelMode[] = ['WALK', 'BIKE', 'TRANSIT', 'CAR'];

export type ModeTime =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'ready'; seconds: number }
  | { state: 'none'; reason: string };

type Trip = { duration: number };
type Entry<T extends Trip> = { trips?: T[]; reason?: string; at: number; reusable: boolean };
export type PlanTrips<T extends Trip> = (mode: TravelMode, signal: AbortSignal) => Promise<T[]>;

const modeNames: Record<TravelMode, string> = { WALK: 'walking', BIKE: 'biking', TRANSIT: 'transit', CAR: 'driving' };

/** The quickest of the trips found, in seconds. */
export function fastestSeconds(trips: readonly Trip[]) {
  let best: number | undefined;
  for (const { duration } of trips) {
    if (Number.isFinite(duration) && duration >= 0 && (best === undefined || duration < best)) best = duration;
  }
  return best;
}

/** Short time for a mode tab: "42 min", "1 h 5 min", "2 h". */
export function formatModeTime(seconds: number) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return minutes + ' min';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours + ' h' + (rest ? ' ' + rest + ' min' : '');
}

export function noTripReason(mode: TravelMode) {
  return mode === 'TRANSIT' ? 'No transit found' : 'No ' + modeNames[mode] + ' route found';
}

const isAbort = (error: unknown) => error instanceof Error && error.name === 'AbortError';
const reasonOf = (error: unknown) => error instanceof Error && error.message ? error.message : 'Not available';

export type ModeTimesOptions = {
  onChange: (mode: TravelMode, time: ModeTime) => void;
  now?: () => number;
};

/**
 * Keeps one trip's results per mode. A new trip (different ends, time or options) cancels the
 * requests still running for the old one and clears the tabs; switching mode keeps them.
 */
export function createModeTimes<T extends Trip>({ onChange, now = Date.now }: ModeTimesOptions) {
  let currentKey: string | undefined;
  let maxAge = Infinity;
  let controller = new AbortController();
  const entries = new Map<TravelMode, Entry<T>>();
  const running = new Set<TravelMode>();
  const shown = new Map<TravelMode, ModeTime>();

  function show(mode: TravelMode, time: ModeTime) {
    const previous = shown.get(mode);
    if (previous && JSON.stringify(previous) === JSON.stringify(time)) return;
    shown.set(mode, time);
    onChange(mode, time);
  }

  function showEntry(mode: TravelMode) {
    const entry = entries.get(mode);
    if (!entry) {
      show(mode, running.has(mode) ? { state: 'loading' } : { state: 'idle' });
      return;
    }
    const seconds = entry.trips && fastestSeconds(entry.trips);
    show(mode, seconds === undefined
      ? { state: 'none', reason: entry.reason ?? noTripReason(mode) }
      : { state: 'ready', seconds });
  }

  const fresh = (entry: Entry<T> | undefined) => !!entry && now() - entry.at <= maxAge;

  function keep(key: string | undefined, maxAgeMs = Infinity) {
    if (key !== undefined && key === currentKey) return;
    controller.abort();
    controller = new AbortController();
    currentKey = key;
    maxAge = maxAgeMs;
    entries.clear();
    running.clear();
    for (const mode of travelModes) show(mode, { state: 'idle' });
  }

  return {
    key: () => currentKey,
    /**
     * Use this trip from now on. `maxAgeMs` is how long a result can be reused, for trips that
     * leave now. Any other trip cancels what was running and clears every tab.
     */
    keep,
    /** The selected mode's own request has started. */
    pending(key: string, mode: TravelMode) {
      if (key !== currentKey || fresh(entries.get(mode))) return;
      show(mode, { state: 'loading' });
    },
    /**
     * Store a mode's result. `reusable` means the trips used the mode's default options, so the
     * tab's own request can reuse them. Pass no result when a request was cancelled.
     */
    record(key: string, mode: TravelMode, result: { trips: T[] } | { error: unknown } | undefined, reusable = true) {
      if (key !== currentKey) return;
      if (result && 'error' in result && isAbort(result.error)) result = undefined;
      if (result) {
        entries.set(mode, 'trips' in result
          ? { trips: result.trips, at: now(), reusable }
          : { reason: reasonOf(result.error), at: now(), reusable: false });
      }
      showEntry(mode);
    },
    /** Trips already found for this mode with its default options, if still fresh. */
    cached(key: string | undefined, mode: TravelMode) {
      if (key === undefined || key !== currentKey) return;
      const entry = entries.get(mode);
      return fresh(entry) && entry!.reusable && entry!.trips?.length ? entry!.trips : undefined;
    },
    /** Ask for the modes that have no fresh result yet, without repeating requests in flight. */
    fill(key: string, modes: readonly TravelMode[], plan: PlanTrips<T>) {
      if (key !== currentKey) return Promise.resolve();
      const signal = controller.signal;
      const wanted = modes.filter((mode) => !running.has(mode) && !fresh(entries.get(mode)));
      return Promise.all(wanted.map(async (mode) => {
        running.add(mode);
        show(mode, { state: 'loading' });
        let result: { trips: T[] } | { error: unknown } | undefined;
        try {
          result = { trips: await plan(mode, signal) };
        } catch (error) {
          result = signal.aborted || isAbort(error) ? undefined : { error };
        }
        if (signal.aborted || key !== currentKey) return;
        running.delete(mode);
        if (result) entries.set(mode, 'trips' in result
          ? { trips: result.trips, at: now(), reusable: true }
          : { reason: reasonOf(result.error), at: now(), reusable: false });
        showEntry(mode);
      })).then(() => undefined);
    },
    /** Forget every result, cancelling requests still running. */
    clear: () => keep(undefined),
  };
}

export type ModeTimes<T extends Trip> = ReturnType<typeof createModeTimes<T>>;

function span(text: string, className = '') {
  const node = document.createElement('span');
  node.className = className;
  node.textContent = text;
  return node;
}

/** Shows a mode's travel time, loading dots or failure note on its tab label inside the route form. */
export function showModeTime(container: ParentNode, travelMode: TravelMode, time: ModeTime) {
  const label = container.querySelector<HTMLElement>('[data-mode-time="' + travelMode + '"]');
  if (!label) return;
  label.dataset.state = time.state;
  label.removeAttribute('title');
  if (time.state === 'ready') {
    label.textContent = formatModeTime(time.seconds);
  } else if (time.state === 'none') {
    label.title = time.reason;
    const dash = span('—');
    dash.setAttribute('aria-hidden', 'true');
    label.replaceChildren(dash, span(time.reason, 'sr-only'));
  } else if (time.state === 'loading') {
    const dots = span('…');
    dots.setAttribute('aria-hidden', 'true');
    label.replaceChildren(dots);
  } else {
    label.replaceChildren();
  }
}
