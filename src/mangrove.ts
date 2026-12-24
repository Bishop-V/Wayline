// Mangrove review keys and signing, with the browser's own WebCrypto. A Mangrove reviewer is an
// ECDSA P-256 key pair, and Mangrove groups reviews by its public key, so the same key on every
// device means the same reviewer. Nothing here touches the page, so it runs in tests too.

/** A Mangrove review key as a JSON Web Key: the P-256 private key that signs a reviewer's reviews. */
export type ReviewJwk = { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string; metadata?: string };

/** What Mangrove's own library marks a private key with, and looks for when it reads one back. */
export const keyMetadata = 'Mangrove private key';

const algorithm = { name: 'ECDSA', namedCurve: 'P-256' } as const;

function bytesToBase64(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text);
}

/** A new review key, made on this device. */
export async function makeReviewKey(): Promise<ReviewJwk> {
  const pair = await crypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  if (kty !== 'EC' || crv !== 'P-256' || !x || !y || !d) throw new Error('This browser couldn’t make a review key.');
  return { kty, crv, x, y, d, metadata: keyMetadata };
}

/** The public key as Mangrove names a reviewer: PEM on one line, the `kid` of every review the key signs. */
export async function publicKeyPem(key: ReviewJwk) {
  const publicKey = await crypto.subtle.importKey('jwk', { kty: key.kty, crv: key.crv, x: key.x, y: key.y }, algorithm, true, ['verify']);
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', publicKey));
  return `-----BEGIN PUBLIC KEY-----${bytesToBase64(spki)}-----END PUBLIC KEY-----`;
}

/** Where reviews are sent and read. */
export const mangroveApi = 'https://api.mangrove.reviews';

/**
 * What Wayline sends as a review's `client_id`. It is the same for every Wayline server, so a review doesn't say
 * which server its writer has an account on.
 */
export const reviewClient = 'https://github.com/Bishop-V/Wayline';

/** The longest opinion Mangrove takes. */
export const maximumOpinion = 500;

/** A review's content, as the person wrote it. */
export type ReviewDraft = { stars: 1 | 2 | 3 | 4 | 5; opinion: string };

/** Where a review of a place points on Mangrove: a `geo:` subject at the place, with its name and 30 metres of uncertainty. */
export function placeSubject(name: string, [lon, lat]: readonly [number, number]) {
  return `geo:${lat.toFixed(6)},${lon.toFixed(6)}?q=${encodeURIComponent(name)}&u=30`;
}

function base64Url(bytes: Uint8Array) {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const textBytes = (text: string) => new TextEncoder().encode(text);

/** Signs a Mangrove payload with the reviewer's key, as Mangrove's own library does: a JWT signed with ES256. */
export async function signPayload(key: ReviewJwk, payload: Record<string, unknown>) {
  const header = {
    alg: 'ES256',
    kid: await publicKeyPem(key),
    jwk: JSON.stringify({ kty: key.kty, crv: key.crv, x: key.x, y: key.y }),
    enc: 'utf-8',
  };
  const signingInput = `${base64Url(textBytes(JSON.stringify(header)))}.${base64Url(textBytes(JSON.stringify(payload)))}`;
  const privateKey = await crypto.subtle.importKey('jwk', { kty: key.kty, crv: key.crv, x: key.x, y: key.y, d: key.d },
    algorithm, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, textBytes(signingInput)));
  return `${signingInput}.${base64Url(signature)}`;
}

const metadata = (nickname?: string, osm?: string) => ({
  client_id: reviewClient,
  ...(nickname ? { nickname } : {}),
  ...(osm ? { osm_id: osm } : {}),
});

const content = (draft: ReviewDraft) => ({
  rating: draft.stars * 20,
  ...(draft.opinion.trim() ? { opinion: draft.opinion.trim().slice(0, maximumOpinion) } : {}),
});

const now = () => Math.floor(Date.now() / 1000);

/** A new review of a place. `osm` is its OpenStreetMap object as Mangrove names it, such as `node/123`. */
export function newReview(subject: string, draft: ReviewDraft, nickname: string, osm?: string) {
  return { sub: subject, ...content(draft), iat: now(), metadata: metadata(nickname, osm) };
}

/** A change to one of the reviewer's own reviews, which keeps its place. */
export function reviewEdit(signature: string, draft: ReviewDraft, nickname?: string) {
  return { sub: `urn:maresi:${signature}`, action: 'edit', ...content(draft), iat: now(), metadata: metadata(nickname) };
}

/** Takes one of the reviewer's own reviews down. */
export function reviewDeletion(signature: string) {
  return { sub: `urn:maresi:${signature}`, action: 'delete', iat: now() };
}

/** Sends something signed to Mangrove. Answers whether it was taken, and if not, what Mangrove said, if it's short. */
export async function sendToMangrove(jwt: string, options: { fetch?: typeof fetch } = {}) {
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${mangroveApi}/submit/${jwt}`, { method: 'PUT' });
  } catch {
    throw new Error('Mangrove couldn’t be reached. Check your connection and try again.');
  }
  // Taken, it answers `true`; a refusal is plain text.
  const text = await response.text().catch(() => '');
  let answer: unknown = text;
  try { answer = JSON.parse(text); } catch { /* Plain text it is. */ }
  const taken = response.ok && answer === true;
  return { taken, said: !taken && typeof answer === 'string' && answer.length < 400 ? answer : '' };
}

/** Sends a signed review to Mangrove and answers its signature, which identifies it there. */
export async function submitReview(jwt: string, options: { fetch?: typeof fetch } = {}) {
  const { taken, said } = await sendToMangrove(jwt, options);
  if (!taken) throw new Error(`Mangrove didn’t take the review.${said ? ` Mangrove said: ${said}` : ''}`);
  return jwt.slice(jwt.lastIndexOf('.') + 1);
}

/** The reviewer's page on Mangrove, which lists every review the key signed. */
export function reviewerPage(kid: string) {
  // Spaces as %20 rather than +, which some readers of a query keep as a plus.
  return `https://mangrove.reviews/list?kid=${encodeURIComponent(kid)}`;
}

/** Reads a review key the person brings as a file, in Mangrove's format, the one MapComplete imports and exports. */
export function readKeyFile(text: string): ReviewJwk {
  let key: unknown;
  try {
    key = JSON.parse(text);
  } catch {
    throw new Error('That file isn’t a Mangrove key file.');
  }
  if (!key || typeof key !== 'object') throw new Error('That file isn’t a Mangrove key file.');
  const { kty, crv, x, y, d, metadata } = key as Record<string, unknown>;
  const part = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
  if (metadata !== keyMetadata || kty !== 'EC' || crv !== 'P-256' || !part(x) || !part(y) || !part(d)) {
    throw new Error('That file isn’t a Mangrove key file.');
  }
  return { kty, crv, x: x as string, y: y as string, d: d as string, metadata: keyMetadata };
}

/** A review key as a file in Mangrove's format, for taking the reviewer to another app or server. */
export function keyFile(key: ReviewJwk) {
  return JSON.stringify({ kty: key.kty, crv: key.crv, x: key.x, y: key.y, d: key.d, metadata: keyMetadata });
}

/**
 * The MapComplete reviewer kept in someone's OpenStreetMap preferences, if they have one. MapComplete saves it under a
 * name ending in `mangroveidentity`, and splits values too long for one preference into numbered parts.
 */
export function mapCompleteKey(preferences: Record<string, string>): ReviewJwk | undefined {
  const names = Object.keys(preferences).filter((name) => name === 'mangroveidentity' || name.endsWith('-mangroveidentity'));
  for (const name of names) {
    const whole = [preferences[name]];
    for (const [lengthName, partName] of [[`${name}-combined-length`, `${name}-combined-`], [`${name}-length`, `${name}-`]]) {
      const count = Number(preferences[lengthName]);
      if (Number.isInteger(count) && count > 0 && count <= 64) {
        whole.push(Array.from({ length: count }, (_, index) => preferences[partName + index] ?? '').join(''));
      }
    }
    for (const text of whole) {
      try {
        return readKeyFile(text ?? '');
      } catch { /* Try the next way it may be kept. */ }
    }
  }
  return undefined;
}
