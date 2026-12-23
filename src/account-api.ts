// Talks to this server's Wayline accounts service at api/account/. The session cookie is HttpOnly, so scripts never see it.

import type { ReviewJwk } from './mangrove';
import { lookupTimeLimit, timeLimit } from './time-limit';

export type WaylineAccount = {
  id: number;
  /** Null for an account that only signs in with OpenStreetMap. */
  username: string | null;
  hasPassword: boolean;
  osm: { id: number; name: string } | null;
  createdAt: string;
  /** Which picture the account shows. Older servers leave it out, which means the letter. */
  picture?: AccountPicture;
  /** When the stored picture last changed, so a new one isn't taken from the browser's cache. */
  pictureVersion?: number;
};

/** The account's first letter, a copy of its OpenStreetMap profile's picture, or one it uploaded. */
export type AccountPicture = 'letter' | 'osm' | 'upload';

/** Picture uploads the server takes, and how large. */
export const pictureTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
export const maximumPictureBytes = 5 * 1024 * 1024;

/** Passwords need at least this many characters. Keep it in step with the server's accounts module. */
export const minimumPassword = 10;

const root = new URL('api/account/', new URL(import.meta.env.BASE_URL, document.baseURI));

export class AccountError extends Error {
  constructor(readonly status: number, text: string) {
    super(text);
  }
}

async function request(path: string, body?: Record<string, unknown> | Blob): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    // Reads have a time limit; a change doesn't, as one that timed out might still have been saved.
    response = await fetch(new URL(path, root), body === undefined ? { credentials: 'same-origin', signal: timeLimit(lookupTimeLimit) } : {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': body instanceof Blob ? body.type : 'application/json' },
      body: body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    throw new AccountError(0, 'Wayline could not be reached. Check your connection.');
  }
  if (!response.headers.get('X-Wayline-Accounts')) throw new AccountError(404, 'Accounts aren’t available on this server.');
  const data = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    throw new AccountError(response.status, typeof data.error === 'string' && data.error ? data.error : 'Something went wrong. Try again.');
  }
  return data;
}

async function call(path: string, body?: Record<string, unknown> | Blob) {
  const data = await request(path, body) as { account?: WaylineAccount | null };
  return data.account ?? null;
}

/** The signed-in account, null when nobody is signed in, or undefined when this server has no accounts. */
export async function currentAccount() {
  try {
    return await call('me');
  } catch (error) {
    if (error instanceof AccountError && (error.status === 404 || error.status === 0)) return undefined;
    throw error;
  }
}

export const createAccount = (username: string, password: string) => call('register', { username, password });
export const signInWithPassword = (username: string, password: string) => call('sign-in', { username, password });
export const signOutOfAccount = () => call('sign-out', {});
/** Gives an OpenStreetMap-only account a username and password, keeping the same account. */
export const addCredentials = (username: string, password: string) => call('credentials', { username, password });
export const changePassword = (current: string, password: string) => call('password', { current, password });
export const unlinkOsm = () => call('osm/unlink', {});
/** Shows the letter, or copies the linked OpenStreetMap profile's picture to this server now. */
export const setPicture = (picture: Exclude<AccountPicture, 'upload'>) => call('picture', { picture });
/** Uploads a picture. The server keeps only its own small copy, with no metadata. */
export const uploadPicture = (file: Blob) => call('picture/upload', file);
/** Where the signed-in account's own picture is served, or undefined for the letter. */
export function pictureAddress(account: WaylineAccount) {
  if (!account.picture || account.picture === 'letter' || account.pictureVersion === undefined) return undefined;
  return new URL(`picture/image?v=${account.pictureVersion}`, root).href;
}
export const deleteAccount = (password?: string) => call('delete', { password });

/** One of the account's review keys, with the public key Mangrove names the reviewer by. */
export type AccountReviewKey = { key: ReviewJwk; publicKey: string; addedAt: string };
/** The key that signs the account's new reviews, and older ones kept so their reviews can still be changed. */
export type AccountReviewKeys = { current: AccountReviewKey | null; old: AccountReviewKey[] };

/** The signed-in account's review keys. Only its own signed-in browsers get them. */
export const reviewKeys = async () => await request('review-key') as AccountReviewKeys;
/** Gives the account its first review key. If it already has one, the answer carries that one instead. */
export const addReviewKey = async (key: ReviewJwk) => await request('review-key', { key }) as AccountReviewKeys;
/** Makes a key the person already has the one that signs the account's new reviews. The old one is kept. */
export const useReviewKey = async (key: ReviewJwk) => await request('review-key/use', { key }) as AccountReviewKeys;
/** Stops the current key signing new reviews. It is kept, so its reviews can still be changed. */
export const retireReviewKey = async () => await request('review-key/retire', {}) as AccountReviewKeys;
