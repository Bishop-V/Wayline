// The person's own location: tracking it where they allow it, showing it on the map, and centring the map on it once
// as the page opens.
import type { MapView } from './map-renderer';
import type { Place, Point } from './places';
import { onMap } from './region';
import { saveLocation } from './start-view';

export const deviceLocationLabel = 'Your location';

/** Is this a trip end that stands for wherever the person is? */
export function isDeviceEndpoint(place?: Place) {
  return place?.kind === 'Coordinates' && place.name === deviceLocationLabel;
}

export function createDeviceLocation(host: { map(): MapView | undefined }) {
  let devicePoint: Point | undefined;
  let mapReadyForLocation = false;
  let initialLocationPending = true;
  const permission = navigator.permissions?.query({ name: 'geolocation' }).catch(() => undefined);

  function cancelCentering() {
    initialLocationPending = false;
  }

  function centerOnInitialLocation() {
    const map = host.map();
    if (!initialLocationPending || !mapReadyForLocation || !map || !devicePoint) return;
    cancelCentering();
    map.centerOn(devicePoint);
  }

  function update(coords?: GeolocationCoordinates) {
    const point: Point | undefined = coords && [coords.longitude, coords.latitude];
    devicePoint = point && onMap(point) ? point : undefined;
    saveLocation(devicePoint);
    host.map()?.setLocation(devicePoint);
    centerOnInitialLocation();
  }

  async function watch() {
    const status = await permission;
    if (!status || !navigator.geolocation) return;
    let watching: number | undefined;
    const sync = () => {
      if (status.state === 'granted') {
        watching ??= navigator.geolocation.watchPosition(({ coords }) => update(coords), (error) => {
          if (error.code === error.PERMISSION_DENIED) update();
        }, { maximumAge: 60_000 });
      } else {
        if (watching !== undefined) navigator.geolocation.clearWatch(watching);
        watching = undefined;
        update();
      }
    };
    status.addEventListener('change', sync);
    sync();
  }

  function read(timeout: number): Promise<GeolocationCoordinates> {
    return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve(coords), reject, { timeout, maximumAge: 60_000 },
    ));
  }

  /** Reads the location now, or nothing when the browser can't or won't give it. */
  async function locate(): Promise<Point | undefined> {
    if (!navigator.geolocation) return;
    try {
      update(await read(5000));
      return devicePoint;
    } catch {
      return undefined;
    }
  }

  return {
    /** Where the person is, when known and on this map. */
    point: () => devicePoint,
    /** Whether the person already lets the page read their location, without asking them. */
    allowed: async () => (await permission)?.state === 'granted',
    update,
    read,
    locate,
    watch,
    cancelCentering,
    /** Whether the map may still move to the person's location by itself. */
    centeringPending: () => initialLocationPending,
    /** Call once the map can be moved. */
    mapReady() {
      mapReadyForLocation = true;
      centerOnInitialLocation();
    },
  };
}
