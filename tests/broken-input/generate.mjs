// Broken input made from a seed, so a failure comes back on the next run with the same seed.
export const seed = Number(process.env.BROKEN_INPUT_SEED ?? 1);

let state = seed >>> 0;
export function random(below) {
  // Mulberry32.
  state = (state + 0x6d2b79f5) >>> 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) % below;
}
export const pick = (list) => list[random(list.length)];

const pieces = ['', ' ', '  ', 'a', 'é', '東京', '🚲', 'ß', 'İ', '\u0000', '\u202e', '\ufeff', '\n', '\r\n', '\t', '"', '\'', '`', '\\', '/', '..', '%',
  '%00', '%zz', '&', '=', '?', '#', ';', ',', '.', '-', '*', '(', ')', '[', ']', '{', '}', '<', '>', ':', '+', '^', '~', '|', 'AND', 'OR', 'NOT',
  'NEAR', 'null', 'undefined', 'NaN', 'Infinity', '-0', '1e309', '90.1', '-181', '9999999999999999999', '17 ave sw', 'coffee near me', 'geo:',
  'https://', 'www.', '<!DOCTYPE', '<gpx>', '<kml>', '{"type":"FeatureCollection"', '"coordinates":', 'DROP TABLE'];

export function words(most = 12) {
  let out = '';
  for (let count = random(most); count >= 0; count--) out += pick(pieces);
  // Now and then, one of the pieces many times over.
  return random(20) === 0 ? out + pick(pieces).repeat(1000 + random(4000)) : out;
}

const plain = [
  () => null,
  () => random(2) === 0,
  () => pick([0, -1, 1, 91, -181, 1e308, -1e308, 0.1, 2 ** 53, random(1000)]),
  () => words(4),
  () => pick([[], {}]),
];

function object(depth, keys) {
  const out = {};
  for (let count = random(6); count >= 0; count--) out[keys.length && random(5) ? pick(keys) : words(2)] = value(depth + 1, keys);
  return out;
}

const nested = [(depth, keys) => Array.from({ length: random(30) }, () => value(depth + 1, keys)), object];

/** Any JSON value, nested a few deep. */
export function value(depth = 0, keys = []) {
  const kind = random(plain.length + (depth < 4 ? nested.length + 1 : 0));
  return kind < plain.length ? plain[kind]() : (nested[kind - plain.length] ?? object)(depth, keys);
}

/** A well-formed text with a few things wrong with it. */
export function damage(text) {
  let out = text;
  for (let count = random(4); count >= 0; count--) {
    const at = random(out.length + 1);
    switch (random(4)) {
      case 0: out = out.slice(0, at); break;
      case 1: out = out.slice(0, at) + words(3) + out.slice(at); break;
      case 2: out = out.slice(0, at) + out.slice(at + 1 + random(20)); break;
      default: out = out.slice(0, at) + out.slice(random(at + 1));
    }
  }
  return out;
}
