// Rules for account pictures that need no browser: the letter an account shows, its colour, and which picture
// addresses from an OpenStreetMap profile Wayline will load.
import type { WaylineAccount } from './account-api';

/** Letter backgrounds: eight hues spread round the colour wheel, all dark enough for white text. */
const letterHues = [178, 212, 262, 318, 352, 28, 96, 140];

/** The name an account goes by: its username, or its OpenStreetMap name. */
export function accountName(account: Pick<WaylineAccount, 'username' | 'osm'>) {
  return account.username ?? account.osm?.name ?? '';
}

/** The first letter of a name, as one user-perceived character, in capitals. */
export function firstLetter(name: string) {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const first = typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(trimmed)[Symbol.iterator]().next().value?.segment
    : Array.from(trimmed)[0];
  return (first ?? '?').toLocaleUpperCase();
}

/** A background colour that stays the same for one account. */
export function letterColour(id: number) {
  return `hsl(${letterHues[Math.abs(Math.trunc(id)) % letterHues.length]} 55% 32%)`;
}

/** Accepts only an https picture address, so a profile can't point the page at anything else. */
export function pictureAddress(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}
