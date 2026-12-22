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
