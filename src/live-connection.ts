import { liveAddress, serverVehicles, thisSite } from './server-api';
import type { LiveMessage, LiveRequest, LiveVehiclesInView } from './server-api';
import { lookupTimeLimit, timeLimit } from './time-limit';

// Follows the live vehicles in the map's view over the server's WebSocket. Where a connection can't be held open,
// such as behind a proxy that doesn't pass WebSockets on, it asks for the view again every few seconds instead.

/** A box in degrees: west, south, east, north. */
export type Box = [number, number, number, number];

const snapshotEvery = 10_000;
const longestRetry = 30_000;
/**
 * The server says so when a feed stops, within 90 seconds. Silence for longer, with vehicles on the map, means the
 * connection died without closing.
 */
const longestSilence = 120_000;

/** The view with a fifth more on each side, so vehicles are already there when the map moves a little. */
export function roomyBox([west, south, east, north]: Box): Box {
  const round = (value: number) => Math.round(value * 1e4) / 1e4;
  const wide = (east - west) * 0.2;
  const high = (north - south) * 0.2;
  const [low, top] = [round(Math.max(-90, south - high)), round(Math.min(90, north + high))];
  if (east - west + 2 * wide >= 360) return [-180, low, 180, top];
  // West ends up greater than east across the 180th meridian, as the server expects.
  const wrap = (value: number) => round(((value + 180) % 360 + 360) % 360 - 180);
  return [wrap(west - wide), low, wrap(east + wide), top];
}

export type LiveVehicles = {
  /** The map moved. */
  moved(): void;
  close(): void;
};

export function followVehicles({ box, show, failed }: {
  /** What the map shows now. */
  box: () => Box;
  show: (vehicles: LiveVehiclesInView) => void;
  /** Vehicles can't be had right now. It keeps trying. */
  failed: () => void;
}): LiveVehicles {
  let socket: WebSocket | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let lost = 0;
  let asked = '';
  let closed = false;
  const lifetime = new AbortController();

  function subscribe() {
    if (socket?.readyState !== WebSocket.OPEN) return;
    const request: LiveRequest = { type: 'subscribe', id: 'map', view: roomyBox(box()) };
    const message = JSON.stringify(request);
    if (message === asked) return;
    asked = message;
    socket.send(message);
  }

  function snapshot() {
    serverVehicles(thisSite(), { bbox: roomyBox(box()).join(',') },
      { signal: AbortSignal.any([lifetime.signal, timeLimit(lookupTimeLimit)]) })
      .then((vehicles) => { if (!closed && socket?.readyState !== WebSocket.OPEN) show(vehicles); })
      .catch(() => { if (!closed && socket?.readyState !== WebSocket.OPEN) failed(); });
  }

  function open() {
    let opened = false;
    const current = new WebSocket(liveAddress(thisSite()));
    socket = current;
    asked = '';
    const listen = () => {
      clearTimeout(silence);
      silence = setTimeout(() => current.close(), longestSilence);
    };
    current.addEventListener('open', () => {
      opened = true;
      subscribe();
      listen();
    });
    current.addEventListener('message', ({ data }) => {
      const message = JSON.parse(String(data)) as LiveMessage;
      listen();
      if (message.type === 'vehicles') {
        lost = 0;
        show(message);
      } else if (message.type === 'error') failed();
    });
    current.addEventListener('close', () => {
      if (closed || socket !== current) return;
      clearTimeout(silence);
      snapshot();
      retry = setTimeout(open, opened ? Math.min(1000 * 2 ** lost, longestRetry) : snapshotEvery);
      lost += 1;
    });
  }

  open();
  return {
    moved: subscribe,
    close() {
      closed = true;
      lifetime.abort();
      clearTimeout(retry);
      clearTimeout(silence);
      socket?.close();
    },
  };
}
