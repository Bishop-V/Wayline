// The signed-in account's Mangrove review keys. The account's server keeps them, so every browser the account signs in
// on writes reviews as the same reviewer; this browser only asks for them, and makes the first one when the account
// writes its first review.
import { addReviewKey, reviewKeys, type AccountReviewKey, type AccountReviewKeys } from './account-api';
import { makeReviewKey } from './mangrove';

let keys: Promise<AccountReviewKeys> | undefined;
let owner: number | undefined;

/** The account's review keys, asked for once per account. */
export function accountReviewKeys(accountId: number) {
  if (owner !== accountId) {
    owner = accountId;
    keys = undefined;
  }
  keys ??= reviewKeys().catch((error: unknown) => {
    keys = undefined;
    throw error;
  });
  return keys;
}

/** The public keys of every reviewer this account has been, for finding its own reviews. */
export async function ownReviewers(accountId: number) {
  const known = await accountReviewKeys(accountId);
  return new Map([known.current, ...known.old].flatMap((key) => (key ? [[key.publicKey, key] as const] : [])));
}

/**
 * The key that signs the account's new reviews. With none yet, this browser makes one and gives it to the account; if
 * another browser got there first, the account keeps that one and this browser uses it.
 */
export async function signingKey(accountId: number): Promise<AccountReviewKey> {
  const known = await accountReviewKeys(accountId);
  if (known.current) return known.current;
  const made = await addReviewKey(await makeReviewKey());
  if (owner === accountId) keys = Promise.resolve(made);
  if (!made.current) throw new Error('Your account couldn’t keep a review key. Try again.');
  return made.current;
}

/** Keeps the keys a change answered with. */
export function setReviewKeys(accountId: number, known: AccountReviewKeys) {
  owner = accountId;
  keys = Promise.resolve(known);
}

/** Forgets the keys, as when someone signs out. */
export function forgetReviewKeys() {
  keys = undefined;
  owner = undefined;
}
