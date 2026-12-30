// The words beside a pin: a long name wrapped or cut to two lines, and the small line under it that says what kind of
// place it is. No DOM, so it can be tested in Node.
import type { Place } from './places';
import { hasKindLine } from './poi-symbols';
import placeSubtitles from './place-subtitles.json';

export type LabelLayout = { text: string; width: number; lines: number };
/** The widest a line of a place's name gets, in rem: about Google Maps' width, so long names wrap and then end in "…". */
export const placeLineLimit = 9.5;

export function labelLayouts(name: string, width: (text: string) => number, rem: number, campus: boolean) {
  const line = name.trim().replace(/\s+/g, ' ');
  const single = { text: line, width: width(line), lines: 1 };
  const words = line.split(' ');
  if (campus && single.width > rem * 10) {
    const lines = [words[0]];
    for (const word of words.slice(1)) {
      const last = lines.length - 1;
      const joined = lines[last] + ' ' + word;
      if (width(joined) > rem * 10) lines.push(word);
      else lines[last] = joined;
    }
    const widest = Math.max(...lines.map(width));
    if (lines.length <= 4 && widest <= rem * 13) return [{ text: lines.join('\n'), width: widest, lines: lines.length }];
  }
  let wrapped: LabelLayout | undefined;
  for (let i = 1; i < words.length; i++) {
    const first = words.slice(0, i).join(' ');
    const second = words.slice(i).join(' ');
    const widest = Math.max(width(first), width(second));
    if (!wrapped || widest < wrapped.width) wrapped = { text: first + '\n' + second, width: widest, lines: 2 };
  }
  const layouts = single.width <= rem * 9 ? [single, wrapped] : [wrapped, single];
  // Like Google Maps, a place name keeps to two short lines; campus titles over their grounds may run wider.
  const lineLimit = campus ? rem * 13 : placeLineLimit * rem;
  const fitting = layouts.filter((layout): layout is LabelLayout => !!layout && layout.width <= lineLimit);
  if (campus) return fitting.slice(0, 1);
  // A longer name is cut short at the end of its second line with an ellipsis rather than left out.
  if (!fitting.some((layout) => layout.lines === 2 && layout.width <= rem * placeLineLimit)) {
    const short = truncatedLayout(words, width, rem * placeLineLimit);
    if (short) fitting.push(short);
  }
  return fitting;
}

/** The name filled into two lines of at most `limit` pixels, the second ending in an ellipsis. */
function truncatedLayout(words: string[], width: (text: string) => number, limit: number): LabelLayout | undefined {
  const clip = (text: string) => {
    let low = 0;
    let high = text.length;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if (width(text.slice(0, mid).trimEnd() + '…') <= limit) low = mid;
      else high = mid - 1;
    }
    return text.slice(0, low).trimEnd().replace(/[\s|,;:·–-]+$/u, '') + '…';
  };
  let first = '';
  let index = 0;
  for (; index < words.length; index++) {
    const joined = first ? first + ' ' + words[index] : words[index];
    if (width(joined) > limit) break;
    first = joined;
  }
  if (!first) return { text: clip(words.join(' ')), width: limit, lines: 1 };
  const rest = words.slice(index).join(' ');
  if (!rest || width(rest) <= limit) return;
  const second = clip(rest);
  return { text: first + '\n' + second, width: Math.max(width(first), width(second)), lines: 2 };
}

// Kinds whose name says enough, or whose kind would only repeat the pin: these get no second line.
const plainKinds = new Set(['building', 'yes', 'shop', 'office', 'company', 'commercial', 'place', 'vacant', 'unknown',
  'park', 'parking', 'bus_stop', 'stop', 'stop_position', 'platform', 'station', 'tram_stop', 'locality']);
const subtitleNames = placeSubtitles as { kinds: Record<string, string>; shops: string[]; cuisines: Record<string, string> };
const subtitleShops = new Set(subtitleNames.shops);
const servesFood = new Set(['restaurant', 'fast_food', 'food_court', 'cafe', 'ice_cream', 'bar', 'pub', 'biergarten', 'bakery']);
const plainCuisines = new Set(['regional', 'local', 'other', 'yes', 'no']);
const words = (value: string) => value.replaceAll('_', ' ').replace(/^./, (first) => first.toUpperCase());

/**
 * What kind of place this is, for the small line under its name, as Google Maps shows from its zoom 18:
 * the cuisine for places to eat ("Pizza", "Chinese"), otherwise the kind ("Convenience store").
 * Like Google, it shows for food, shops and hotels, and even when the name says the same ("Pizza Hut", "Pizza").
 */
export function placeDetail(place: Pick<Place, 'kind' | 'name' | 'campus' | 'cuisine'>) {
  const kind = place.kind.split(';')[0].trim();
  if (place.campus || plainKinds.has(kind) || kind.includes(':') || !/^[a-z][a-z0-9_-]*$/.test(kind)) return;
  if (!hasKindLine(kind) && !subtitleShops.has(kind)) return;
  if (servesFood.has(kind)) {
    for (const cuisine of place.cuisine?.split(';') ?? []) {
      const value = cuisine.trim().toLowerCase().replaceAll(' ', '_');
      if (!value || plainCuisines.has(value)) continue;
      const name = subtitleNames.cuisines[value] ?? (/^[a-z][a-z_-]*$/.test(value) ? words(value) : undefined);
      if (name) return name;
    }
  }
  return subtitleNames.kinds[kind] ?? words(kind);
}
