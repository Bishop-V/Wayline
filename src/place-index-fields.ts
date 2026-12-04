export const normalize = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '').replace(/['’]/g, '').replace(/[^\p{Letter}\p{Number}]+/gu, ' ').trim();

export const placeCell = (coordinate: number) => Math.floor(coordinate * 20);

export function baseOsmReference(id: string) {
  // The local vector-tile index encodes the OSM type in the high bits.
  const match = /^(?:pois|places):(\d+)$/.exec(id);
  const encoded = Number(match?.[1]);
  const type = ['', 'node', 'way', 'relation'][Math.floor(encoded / 2 ** 44)];
  return Number.isSafeInteger(encoded) && type ? `${type}/${encoded % 2 ** 44}` : undefined;
}

const streetWords: Record<string, string> = {
  ave: 'avenue', blvd: 'boulevard', cres: 'crescent', dr: 'drive', hwy: 'highway',
  rd: 'road', st: 'street', tr: 'trail', northwest: 'nw', northeast: 'ne', southwest: 'sw', southeast: 'se',
};
export const normalizeAddress = (value: string) => normalize(value).replace(/\b(\d+)(?:st|nd|rd|th)\b/g, '$1')
  .split(' ').map((word) => Object.hasOwn(streetWords, word) ? streetWords[word] : word).join(' ');

export function oneEdit(word: string, token: string) {
  if (word.length < 4 || Math.abs(word.length - token.length) > 1 || /\d/.test(word + token)) return false;
  let index = 0;
  while (index < word.length && word[index] === token[index]) index++;
  if (word.length > token.length) return word.slice(index + 1) === token.slice(index);
  if (token.length > word.length) return word.slice(index) === token.slice(index + 1);
  return word.slice(index + 1) === token.slice(index + 1)
    || (word[index] === token[index + 1] && word[index + 1] === token[index] && word.slice(index + 2) === token.slice(index + 2));
}
