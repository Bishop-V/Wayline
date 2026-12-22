// Talks to this server's Wayline accounts service at api/account/. The session cookie is HttpOnly, so scripts never see it.

export type WaylineAccount = {
  id: number;
  /** Null for an account that only signs in with OpenStreetMap. */
  username: string | null;
  hasPassword: boolean;
  osm: { id: number; name: string } | null;
  createdAt: string;
  /** Which picture the account shows. Older servers leave it out, which means the letter. */
  picture?: AccountPicture;
};

/** The account's first letter, or the picture on its linked OpenStreetMap profile. */
export type AccountPicture = 'letter' | 'osm';

/** Passwords need at least this many characters. Keep it in step with scripts/accounts.mjs. */
export const minimumPassword = 10;

const root = new URL('api/account/', new URL(import.meta.env.BASE_URL, document.baseURI));

export class AccountError extends Error {
  constructor(readonly status: number, text: string) {
    super(text);
  }
}

async function call(path: string, body?: Record<string, unknown>) {
  let response: Response;
  try {
    response = await fetch(new URL(path, root), body === undefined ? { credentials: 'same-origin' } : {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new AccountError(0, 'Wayline could not be reached. Check your connection.');
  }
  if (!response.headers.get('X-Wayline-Accounts')) throw new AccountError(404, 'Accounts aren’t available on this server.');
  const data = await response.json().catch(() => ({})) as { account?: WaylineAccount | null; error?: string };
  if (!response.ok) throw new AccountError(response.status, data.error || 'Something went wrong. Try again.');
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
/** Chooses the account's picture. The server keeps only this choice, never an image. */
export const setPicture = (picture: AccountPicture) => call('picture', { picture });
export const deleteAccount = (password?: string) => call('delete', { password });
