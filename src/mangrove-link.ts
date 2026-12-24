// Links the account's review key to a Mangrove account the person already has, made there with OpenStreetMap, Bluesky
// or a passkey. Mangrove keeps such an account's own key and never hands it out, so Wayline keeps signing with its
// key: the person lists that key on their Mangrove account page, and then the key claims the account's identity. From
// then on Mangrove counts reviews by both keys as one reviewer's, the ones from before included. This works from any
// Wayline server, as it needs nothing set up at Mangrove. Nothing here touches the page, so it runs in tests too.
import { mangroveApi, reviewClient, sendToMangrove, signPayload, type ReviewJwk } from './mangrove';
import { lookupTimeLimit, timeLimit } from './time-limit';

type Options = { fetch?: typeof fetch };

const accountPage = 'https://signer.mangrove.reviews/manage';
const base58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/** The public half of a review key as a `did:key`, the form Mangrove's account page lists keys in. */
export function didKey(key: Pick<ReviewJwk, 'x' | 'y'>) {
  const part = (text: string) => Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
  // The multicodec prefix of a P-256 public key, then its compressed point: whether y is odd, and x.
  const bytes = [0x80, 0x24, 2 + (part(key.y).at(-1)! & 1), ...part(key.x)];
  let number = bytes.reduce((total, byte) => total * 256n + BigInt(byte), 0n);
  let text = '';
  for (; number > 0n; number /= 58n) text = base58[Number(number % 58n)] + text;
  return `did:key:z${text}`;
}

/** The person's Mangrove account page. Given a key, the page offers to add it once they've signed in. */
export function mangroveAccountPage(key?: Pick<ReviewJwk, 'x' | 'y'>) {
  return key ? `${accountPage}#${new URLSearchParams({ add_key: didKey(key) })}` : accountPage;
}

/** Every review of a Mangrove identity, whichever key signed it. */
export function identityPage(did: string) {
  return `https://mangrove.reviews/list?did=${encodeURIComponent(did)}`;
}

/** The identity that a review key's reviews count under, if it's linked to one. */
export async function linkedIdentity(publicKey: string, options: Options = {}): Promise<string | undefined> {
  const response = await (options.fetch ?? fetch)(`${mangroveApi}/issuer/${encodeURIComponent(publicKey)}`,
    { signal: timeLimit(lookupTimeLimit) });
  if (!response.ok) throw new Error('Mangrove couldn’t be asked about your account.');
  const { did } = await response.json() as { did?: unknown };
  return typeof did === 'string' && did ? did : undefined;
}

const didPattern = /did:(?:plc:[a-z2-7]{24}(?![a-z0-9])|web:[A-Za-z0-9._:%-]*[A-Za-z0-9])/;

/**
 * The identity in what someone pasted: the identity as their account page shows it, or a link that has it. Anything
 * else may be another address Mangrove knows them by, such as a Bluesky handle, which Mangrove looks up.
 */
export async function findIdentity(pasted: string, options: Options = {}): Promise<string> {
  const text = pasted.trim();
  let decoded = text;
  try { decoded = decodeURIComponent(text); } catch { /* It had a stray % in it. */ }
  const did = decoded.match(didPattern)?.[0];
  if (did) return did;
  const alias = text.replace(/^(?:https?:\/\/|at:\/\/|@)/, '').replace(/\/+$/, '');
  const unknown = 'Mangrove doesn’t know that identity. Copy the one that starts with “did:” at the top of your Mangrove account page.';
  if (!alias.includes('.') || /\s/.test(alias)) throw new Error(unknown);
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${mangroveApi}/identity/${encodeURIComponent(alias)}`, { signal: timeLimit(lookupTimeLimit) });
  } catch {
    throw new Error('Mangrove couldn’t be reached. Check your connection and try again.');
  }
  const found = await response.json().catch(() => undefined) as { did?: unknown } | undefined;
  if (!response.ok || typeof found?.did !== 'string') throw new Error(unknown);
  return found.did;
}

/** Signs and sends the claim that links the key to an identity. Mangrove takes it once the account lists the key. */
export async function claimIdentity(key: ReviewJwk, did: string, options: Options = {}) {
  const claim = { sub: did, action: 'identity', iat: Math.floor(Date.now() / 1000), metadata: { client_id: reviewClient } };
  const { taken, said } = await sendToMangrove(await signPayload(key, claim), options);
  if (taken) return;
  throw new Error(/does not list/.test(said)
    ? `Your Mangrove account doesn’t list Wayline’s key (ending in ${didKey(key).slice(-6)}) yet. `
      + 'Add it on your Mangrove account page, then try again.'
    : `Mangrove didn’t link your account.${said ? ` It said: ${said}` : ''}`);
}
