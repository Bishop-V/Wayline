import type { Place, PlaceBounds, Point } from './places';
import { placeCell } from './place-index-fields';
import { serverPlacesIn, thisSite } from './server-api';
import type { PlaceSummary } from './server-api';

export type OrderedPlace = { place: Place; order: number };

/** Where the map reads the places it may show a pin for. */
export type PinIndex = {
  readonly hasPlaces: boolean;
  /** The places come from the site's server, so they reach as far as it says, not just the region built into the app. */
  readonly fromServer?: boolean;
  /** The places known so far in one grid cell. */
  cell(key: string): OrderedPlace[];
  /** Loads what the map needs for a view; `kinds` keeps to those kinds, for a view that shows no others. */
  want?(bounds: PlaceBounds, zoom: number, kinds?: readonly string[]): void;
  /** Hears when places arrived after `want`, so layouts made without them can be made again. */
  subscribe?(listener: () => void): void;
};

/** A square of the map asked for in one go. Its side is a grid cell's, halved `depth` times. */
type Square = {
  x: number; y: number; depth: number; kinds?: readonly string[];
  state: 'new' | 'asking' | 'loaded'; retryAt: number;
  places: OrderedPlace[]; more: boolean; parts?: Square[];
};

/** Most places the server lists at once. A square with more is asked for again in quarters. */
const mostPlaces = 500;
/** Requests under way at once, so a busy view neither floods a small server nor waits past the timeout. */
const mostRequests = 6;
/** Squares are quartered down to about this many pixels on the map: only a few pins fit in one. */
const smallestSquare = 256;
/** The smallest square is about 170 m, whatever the zoom. */
const deepest = 5;
/** A few kinds make a short list, so for those a square starts out four grid cells wide. */
const fewKindsDepth = -2;
/** How many squares away from the view are kept for when the map comes back. */
const squaresKept = 400;
const retryAfterMs = 5000;
/** Answers often come close together; the map is laid out once for all of them. */
const gatherMs = 50;

const cellsPerDegree = 20;
const side = (depth: number) => 1 / (cellsPerDegree * 2 ** depth);

/**
 * The map's pins from this site's server, for a site with no place list of its own. The server lists the places
 * nearest the middle of a square and says when there are more, so a crowded square is asked for again in quarters
 * until every part of the view has its places.
 */
export function serverPins(toPlace: (summary: PlaceSummary) => Place | undefined): PinIndex {
  const all = new Map<string, Square>();
  const few = new Map<string, Square>();
  const listeners = new Set<() => void>();
  let view: { bounds: PlaceBounds; middle: Point; zoom: number; kinds?: readonly string[] } | undefined;
  let requests = 0;
  let found = false;
  let telling: ReturnType<typeof setTimeout> | undefined;

  const square = (x: number, y: number, depth: number, kinds?: readonly string[]): Square =>
    ({ x, y, depth, kinds, state: 'new', retryAt: 0, places: [], more: false });

  function inView({ x, y, depth }: Square) {
    const size = side(depth);
    const [[west, south], [east, north]] = view!.bounds;
    return x * size <= east && (x + 1) * size >= west && y * size <= north && (y + 1) * size >= south;
  }

  /** The squares the view still needs, the biggest first and then those nearest its middle. */
  function missing() {
    if (!view) return [];
    const { bounds: [[west, south], [east, north]], middle, zoom, kinds } = view;
    const depth = kinds ? fewKindsDepth : 0;
    const squares = kinds ? few : all;
    const size = side(depth);
    const smallest = smallestSquare * 360 / (512 * 2 ** zoom);
    const wanted: Square[] = [];
    function visit(part: Square) {
      if (!inView(part)) return;
      if (part.state === 'new') {
        if (part.retryAt <= Date.now()) wanted.push(part);
      } else if (part.state === 'loaded' && part.more && part.depth < deepest && side(part.depth) > smallest) {
        const [x, y] = [part.x * 2, part.y * 2];
        part.parts ??= [[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]].map(([a, b]) => square(a, b, part.depth + 1, part.kinds));
        part.parts.forEach(visit);
      }
    }
    for (let x = Math.floor(west / size); x * size < east; x++) {
      for (let y = Math.floor(south / size); y * size < north; y++) {
        const key = x + ':' + y;
        const known = squares.get(key) ?? square(x, y, depth, kinds);
        // Last in the map is last to be forgotten.
        squares.delete(key);
        squares.set(key, known);
        visit(known);
      }
    }
    const distance = ({ x, y, depth }: Square) =>
      Math.hypot((x + 0.5) * side(depth) - middle[0], (y + 0.5) * side(depth) - middle[1]);
    return wanted.sort((a, b) => a.depth - b.depth || distance(a) - distance(b));
  }

  function load() {
    if (requests >= mostRequests) return;
    for (const next of missing().slice(0, mostRequests - requests)) ask(next);
    for (const squares of [all, few]) {
      for (const [key, known] of squares) {
        if (squares.size <= squaresKept || inView(known)) break;
        squares.delete(key);
      }
    }
  }

  function ask(wanted: Square) {
    const { x, y, depth, kinds } = wanted;
    const size = side(depth);
    const bbox = [Math.max(-180, x * size), Math.max(-90, y * size), Math.min(180, (x + 1) * size), Math.min(90, (y + 1) * size)]
      .map((value) => value.toFixed(7)).join(',');
    wanted.state = 'asking';
    requests++;
    void serverPlacesIn(thisSite(), { bbox, limit: String(mostPlaces), ...(kinds ? { kind: kinds.join(',') } : {}) },
      { signal: AbortSignal.timeout(8000) }).then((answer) => {
      wanted.places = answer.places.flatMap((summary) => {
        const place = toPlace(summary);
        // The older of two equal places comes first, whichever answer arrives first.
        return place ? [{ place, order: Number(place.osm?.split('/')[1] ?? 0) }] : [];
      });
      wanted.more = answer.more;
      wanted.state = 'loaded';
      if (!wanted.places.length) return;
      found = true;
      telling ??= setTimeout(() => {
        telling = undefined;
        for (const listener of listeners) listener();
      }, gatherMs);
    }, () => {
      wanted.state = 'new';
      wanted.retryAt = Date.now() + retryAfterMs;
    }).finally(() => {
      requests--;
      load();
    });
  }

  return {
    fromServer: true,
    get hasPlaces() { return found; },
    subscribe(listener) { listeners.add(listener); },
    want([[west, south], [east, north]], zoom, kinds) {
      const bounds: PlaceBounds = [[Math.max(-180, west), Math.max(-90, south)], [Math.min(180, east), Math.min(90, north)]];
      view = { bounds, middle: [(west + east) / 2, (south + north) / 2], zoom, kinds };
      load();
    },
    cell(key) {
      const [x, y] = key.split(':').map(Number);
      const places = new Map<string, OrderedPlace>();
      function collect(part?: Square) {
        if (!part) return;
        for (const entry of part.places) {
          const [lon, lat] = entry.place.point;
          if (placeCell(lon) === x && placeCell(lat) === y && !places.has(entry.place.id)) places.set(entry.place.id, entry);
        }
        part.parts?.forEach(collect);
      }
      collect(all.get(key));
      const wide = 2 ** -fewKindsDepth;
      collect(few.get(Math.floor(x / wide) + ':' + Math.floor(y / wide)));
      return [...places.values()];
    },
  };
}
