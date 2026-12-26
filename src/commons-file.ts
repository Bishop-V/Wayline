// Pure helpers for Wikimedia Commons uploads and lookups. No DOM or network access here.
import type { PlacePhoto } from './places';

export type CommonsPlace = {
  name: string;
  point: [number, number];
  osm?: string;
  wikidata?: string;
  area?: string;
};

export type CommonsFileDetails = {
  description: string;
  date: string;
  author: string;
  categories: string[];
  place: CommonsPlace;
};

const forbiddenTitleCharacters = /[#<>[\]|{}:/\\\u0000-\u001f\u007f]/g;
export const acceptedImageTypes: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

export function fileExtension(type: string) {
  return acceptedImageTypes[type];
}

/** Commons file names must be meaningful, unique, and free of characters MediaWiki rejects in titles. */
export function cleanFileName(value: string, extension: string) {
  const stem = value.normalize('NFC').replace(/\.(jpe?g|png|webp)$/i, '').replace(forbiddenTitleCharacters, ' ')
    .replace(/\s+/g, ' ').replace(/^[\s.~-]+|[\s.~-]+$/g, '');
  const limited = [...stem].slice(0, 200).join('').trim();
  return limited ? limited + '.' + extension : '';
}

export function suggestedFileName(place: CommonsPlace, date: string, extension: string) {
  const parts = [place.name, place.area && place.area !== place.name ? place.area : ''].filter(Boolean).join(', ');
  return cleanFileName(parts + (date ? ' ' + date : ''), extension);
}

export function cleanCategory(value: string) {
  const name = value.trim().replace(/^\[\[|\]\]$/g, '').replace(/^category:/i, '').replaceAll('_', ' ')
    .replace(/\s+/g, ' ').trim();
  if (!name || /[#<>[\]|{}]/.test(name) || name.length > 200) return;
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function parseCategories(value: string) {
  return [...new Set(value.split(/[\n,;]+/).map(cleanCategory).filter((name) => name !== undefined))];
}

/** The calendar day on this device, such as `2026-12-26`. In the evening the day in UTC can already be the next one. */
export function localIsoDate(time: number) {
  const date = new Date(time);
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

export function isIsoDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+date) && date.toISOString().startsWith(value);
}

/** Keeps the contributor's words literal so they cannot break the description template. */
function literal(text: string) {
  const cleaned = text.replace(/<\/?nowiki\s*\/?>/gi, '').replace(/\r\n?/g, '\n').trim();
  return cleaned ? '<nowiki>' + cleaned + '</nowiki>' : '';
}

function coordinate(value: number) {
  return Number(value.toFixed(6)).toString();
}

export function validWikidata(id?: string) {
  return id && /^Q[1-9]\d*$/.test(id) ? id : undefined;
}

export function fileDescriptionPage(details: CommonsFileDetails) {
  const { place } = details;
  const [lon, lat] = place.point;
  const wikidata = validWikidata(place.wikidata);
  // No links to other websites here: Commons can ask a new account to solve a CAPTCHA before
  // saving a page that adds one, and an upload from Wayline has no way to show it.
  const placeLink = wikidata ? 'Place: [[d:' + wikidata + '|' + wikidata + ']]' : '';
  const description = [literal(details.description), placeLink]
    .filter(Boolean).join('\n\n');
  const author = details.author.replace(/[[\]|{}<>]/g, '');
  const lines = [
    '=={{int:filedesc}}==',
    '{{Information',
    '|description={{en|1=' + description + '}}',
    '|date=' + (isIsoDate(details.date) ? details.date : ''),
    '|source={{own}}',
    '|author=[[User:' + author + '|' + author + ']]',
    '}}',
    '{{Object location|' + coordinate(lat) + '|' + coordinate(lon) + '}}',
    '',
    '=={{int:license-header}}==',
    '{{self|cc-by-sa-4.0}}',
    '',
    ...details.categories.map((name) => '[[Category:' + name + ']]'),
  ];
  return lines.join('\n').trimEnd() + '\n';
}

export function uploadSummary(place: CommonsPlace) {
  return 'Photo of ' + place.name.replace(/[[\]{}|<>]/g, '') + ', uploaded with Wayline';
}

/**
 * Commons' own upload page, with what is known about the place filled in. Its `lat` and `lon` are
 * left out: they say where the camera stood, and only the photo or its photographer knows that.
 */
export function commonsUploadPage(place: CommonsPlace & { address?: string }, category?: string) {
  // The description is wikitext, so the place's own words keep no characters that mean something there.
  const plain = (text = '') => text.replace(/[[\]{}|<>]/g, ' ').replace(/\s+/g, ' ').trim();
  const name = plain(place.name);
  const wikidata = validWikidata(place.wikidata);
  const url = new URL('https://commons.wikimedia.org/wiki/Special:UploadWizard');
  url.searchParams.set('caption', name);
  url.searchParams.set('description', [
    [name, plain(place.address)].filter(Boolean).join(', '),
    wikidata && 'Place: [[d:' + wikidata + '|' + wikidata + ']]',
  ].filter(Boolean).join('\n\n'));
  const cleaned = category && cleanCategory(category);
  if (cleaned) url.searchParams.set('categories', cleaned);
  return url.href;
}

/** Structured data for the new file: a caption and, when known, what it depicts. */
export function structuredData(caption: string, wikidata?: string) {
  const data: { labels?: Record<string, { language: string; value: string }>; claims?: unknown[] } = {};
  const text = caption.replace(/\s+/g, ' ').trim().slice(0, 250);
  if (text) data.labels = { en: { language: 'en', value: text } };
  const item = validWikidata(wikidata);
  if (item) {
    data.claims = [{
      type: 'statement',
      mainsnak: {
        snaktype: 'value', property: 'P180',
        datavalue: { type: 'wikibase-entityid', value: { 'entity-type': 'item', 'numeric-id': Number(item.slice(1)), id: item } },
      },
      rank: 'normal',
    }];
  }
  return data.labels || data.claims ? data : undefined;
}

function readAscii(view: DataView, offset: number, length: number) {
  let text = '';
  for (let index = 0; index < length && offset + index < view.byteLength; index++) {
    const code = view.getUint8(offset + index);
    if (!code) break;
    text += String.fromCharCode(code);
  }
  return text;
}

/** Reads DateTimeOriginal (or DateTime) from a JPEG's EXIF block, returning YYYY-MM-DD. */
export function exifDate(buffer: ArrayBuffer) {
  const view = new DataView(buffer);
  if (view.byteLength < 4 || view.getUint16(0) !== 0xffd8) return;
  let offset = 2;
  while (offset + 4 <= view.byteLength) {
    const marker = view.getUint16(offset);
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return;
    const size = view.getUint16(offset + 2);
    if (marker === 0xffe1 && readAscii(view, offset + 4, 6) === 'Exif') {
      return tiffDate(view, offset + 10, offset + 2 + size);
    }
    offset += 2 + size;
  }
}

function tiffDate(view: DataView, start: number, end: number) {
  if (start + 8 > Math.min(end, view.byteLength)) return;
  const little = view.getUint16(start) === 0x4949;
  const read16 = (at: number) => view.getUint16(at, little);
  const read32 = (at: number) => view.getUint32(at, little);
  const limit = Math.min(end, view.byteLength);
  const entries = (directory: number) => {
    const at = start + directory;
    if (at + 2 > limit) return [];
    const count = read16(at);
    const list: { tag: number; type: number; count: number; value: number }[] = [];
    for (let index = 0; index < count; index++) {
      const entry = at + 2 + index * 12;
      if (entry + 12 > limit) break;
      list.push({ tag: read16(entry), type: read16(entry + 2), count: read32(entry + 4), value: entry + 8 });
    }
    return list;
  };
  const text = (entry: { type: number; count: number; value: number }) => {
    if (entry.type !== 2) return '';
    const at = entry.count > 4 ? start + read32(entry.value) : entry.value;
    return at + entry.count <= limit ? readAscii(view, at, entry.count) : '';
  };
  const root = entries(read32(start + 4));
  const exifPointer = root.find((entry) => entry.tag === 0x8769);
  const exif = exifPointer ? entries(read32(exifPointer.value)) : [];
  const original = exif.find((entry) => entry.tag === 0x9003) ?? root.find((entry) => entry.tag === 0x0132);
  const match = original && /^(\d{4}):(\d{2}):(\d{2})/.exec(text(original));
  if (!match) return;
  const date = match[1] + '-' + match[2] + '-' + match[3];
  return isIsoDate(date) ? date : undefined;
}

type ImageInfo = {
  thumburl?: string;
  descriptionurl?: string;
  extmetadata?: Record<string, { value?: unknown } | undefined>;
};

function plainText(value: unknown) {
  if (typeof value !== 'string') return '';
  return value.replace(/<[^>]*>/g, '').replaceAll('&amp;', '&').replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'").replaceAll('&nbsp;', ' ').replace(/\s+/g, ' ').trim();
}

function metadataDate(value: unknown) {
  const match = /^(\d{4})(?:[-:](\d{2})(?:[-:](\d{2}))?)?(?=$|[T ])/.exec(plainText(value));
  if (!match) return;
  const [, year, month, day] = match;
  return isIsoDate([year, month ?? '01', day ?? '01'].join('-')) ? [year, month, day].filter(Boolean).join('-') : undefined;
}

/** Same licence and credit rules as the photo import in scripts/prepare-photos.mjs. */
export function commonsPhoto(info?: ImageInfo): PlacePhoto | undefined {
  const metadata = info?.extmetadata;
  const license = plainText(metadata?.LicenseShortName?.value);
  if (!info?.thumburl || !/^(CC0|CC BY(?:-SA)? |Public domain|PDM)/i.test(license)) return;
  const author = plainText(metadata?.Attribution?.value || metadata?.Artist?.value);
  if (/^CC BY/i.test(license) && !author) return;
  try {
    const url = new URL(info.thumburl);
    if (url.protocol !== 'https:' || !['upload.wikimedia.org', 'thumb.wikimedia.org'].includes(url.hostname)) return;
    const source = new URL(info.descriptionurl ?? '');
    if (source.origin !== 'https://commons.wikimedia.org') return;
    const licenseUrl = plainText(metadata?.LicenseUrl?.value);
    return {
      url: url.href, source: source.href, author, license,
      licenseUrl: licenseUrl.startsWith('https://creativecommons.org/') ? licenseUrl : undefined,
      taken: metadataDate(metadata?.DateTimeOriginal?.value),
    };
  } catch { return; }
}

/** Commons file page URLs can differ in encoding; compare them by normalized title. */
export function commonsKey(source: string) {
  try {
    const url = new URL(source);
    return decodeURIComponent(url.pathname.replace(/^\/wiki\//, '')).replaceAll('_', ' ').toLowerCase();
  } catch { return source; }
}
