/**
 * Pure helpers for Wayline's embed URLs, #map= view links, and iframe snippets.
 */

export const minEmbedSize = 200;
export const maxEmbedSize = 4096;

export const embedPresets = {
  small: { label: 'Small (400 × 300)', width: 400, height: 300 },
  medium: { label: 'Medium (600 × 450)', width: 600, height: 450 },
  large: { label: 'Large (800 × 600)', width: 800, height: 600 },
} as const;

export type EmbedPreset = keyof typeof embedPresets;

export function clampEmbedSize(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(maxEmbedSize, Math.max(minEmbedSize, Math.round(value)));
}

/** Encodes a camera center [lon, lat] and MapLibre zoom into Wayline's `map=zoom/lat/lon` fragment parameter. */
export function mapHash(center: readonly [number, number], zoom: number): string {
  return `map=${zoom.toFixed(2)}/${center[1].toFixed(5)}/${center[0].toFixed(5)}`;
}

/** Parses `#map=zoom/lat/lon` (or `map=zoom/lat/lon`) into `{ zoom, center: [lon, lat] }`. */
export function parseMapHash(hash: string): { zoom: number; center: [number, number] } | undefined {
  const clean = hash.replace(/^#/, '').trim();
  if (!clean) return undefined;
  const raw = new URLSearchParams(clean).get('map') ?? (clean.startsWith('map=') ? clean.slice(4) : undefined);
  if (!raw) return undefined;
  const parts = raw.split('/');
  // An empty part would read as 0 and move the map to zoom 0 or to 0, 0.
  if (parts.length !== 3 || parts.some((part) => !part.trim())) return undefined;
  const zoom = Number(parts[0]);
  const lat = Number(parts[1]);
  const lon = Number(parts[2]);
  if (!Number.isFinite(zoom) || !Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
  if (zoom < 0 || zoom > 24 || Math.abs(lat) > 90 || Math.abs(lon) > 180) return undefined;
  return { zoom, center: [lon, lat] };
}

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

/** Turns a Wayline app link (`.../#pin=...` or `.../index.html#...`) into its `embed.html#...` sibling URL. */
export function embedUrlFromAppUrl(appUrl: string): string {
  const url = new URL(appUrl);
  url.search = '';
  if (url.pathname.endsWith('.html')) {
    url.pathname = url.pathname.replace(/[^/]+$/, 'embed.html');
  } else if (url.pathname.endsWith('/')) {
    url.pathname += 'embed.html';
  } else {
    url.pathname += '/embed.html';
  }
  return url.href;
}

/** Turns an `embed.html#...` URL back into the full Wayline app URL in the same directory. */
export function fullMapUrlFromEmbedUrl(embedUrl: string): string {
  const url = new URL(embedUrl);
  url.search = '';
  url.pathname = url.pathname.replace(/(?:embed\.html|index\.html)$/, '');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

/** Builds the copyable `<iframe>` snippet for pasting onto another web page. */
export function embedIframeHtml(
  embedUrl: string,
  options: { width: number; height: number; title?: string },
): string {
  const width = clampEmbedSize(options.width, embedPresets.medium.width);
  const height = clampEmbedSize(options.height, embedPresets.medium.height);
  const title = options.title?.trim() || 'Wayline map';
  return `<iframe src="${escapeAttribute(embedUrl)}" width="${width}" height="${height}" style="border:0;" allowfullscreen loading="lazy" referrerpolicy="no-referrer-when-downgrade" title="${escapeAttribute(title)}"></iframe>`;
}
