// Street-level pictures from the Panoramax federation that look toward a place.
import contribute from '../config/contribute.json';

export type StreetPicture = {
  id: string;
  thumbnail: string;
  viewer: string;
  taken?: string;
  author?: string;
  license?: string;
};

type Feature = {
  id?: unknown;
  properties?: { datetime?: unknown; license?: unknown; 'geovisio:producer'?: unknown };
  providers?: { name?: unknown; roles?: unknown }[];
  assets?: Record<string, { href?: unknown } | undefined>;
};

const settings = contribute.panoramax;
export const panoramaxEnabled = Boolean(settings?.api);
const licenseNames: Record<string, string> = {
  'CC-BY-SA-4.0': 'CC BY-SA 4.0',
  'CC-BY-4.0': 'CC BY 4.0',
  'CC0-1.0': 'CC0',
  'etalab-2.0': 'Licence Ouverte 2.0',
};

function text(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

function httpsUrl(value: unknown) {
  try {
    const url = new URL(text(value));
    return url.protocol === 'https:' ? url.href : undefined;
  } catch { return; }
}

export function streetPicture(feature: Feature): StreetPicture | undefined {
  const id = text(feature.id);
  if (!/^[\w-]{8,64}$/.test(id)) return;
  const thumbnail = httpsUrl(feature.assets?.thumb?.href) ?? httpsUrl(feature.assets?.sd?.href);
  if (!thumbnail) return;
  const viewer = new URL(settings.viewer);
  viewer.hash = new URLSearchParams({ focus: 'pic', pic: id }).toString();
  const producer = text(feature.properties?.['geovisio:producer'])
    || text(feature.providers?.find((provider) => Array.isArray(provider.roles) && provider.roles.includes('producer'))?.name);
  const license = text(feature.properties?.license);
  const date = /^\d{4}-\d{2}-\d{2}/.exec(text(feature.properties?.datetime))?.[0];
  return { id, thumbnail, viewer: viewer.href, taken: date, author: producer || undefined, license: licenseNames[license] ?? (license || undefined) };
}

/** Finds up to `limit` pictures taken within about 30 m that face the place, newest first. */
export async function streetPictures([lon, lat]: [number, number], limit = 4, signal?: AbortSignal) {
  if (!panoramaxEnabled) return [];
  const url = new URL('api/search', settings.api.endsWith('/') ? settings.api : settings.api + '/');
  url.search = new URLSearchParams({
    place_position: lon.toFixed(6) + ',' + lat.toFixed(6),
    place_distance: '2-30',
    limit: String(Math.max(limit * 3, 12)),
  }).toString();
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal, headers: { Accept: 'application/geo+json, application/json' } });
  if (!response.ok) return [];
  const body = await response.json().catch(() => undefined) as { features?: Feature[] } | undefined;
  const pictures = (body?.features ?? []).map(streetPicture).filter((picture) => picture !== undefined);
  return pictures.sort((a, b) => (b.taken ?? '').localeCompare(a.taken ?? '')).slice(0, limit);
}
