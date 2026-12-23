// Wikimedia sign-in for Commons uploads: OAuth 2.0 authorization code flow with PKCE.
// Wayline registers a non-confidential client, so no secret is stored in the browser or on the server.
// The token exchange goes through this site's server only because Wikimedia's token endpoint
// is not guaranteed to answer cross-origin requests; the server adds nothing to the request.
import contribute from '../config/contribute.json';
import { siteClientId } from './client-ids';

type PendingSignIn = { state: string; verifier: string; hash: string; place?: string; created: number };
type StoredSession = { token: string; expires: number; username?: string };
export type WikimediaSession = { token: string; username: string };

const pendingKey = 'wayline:wikimedia-sign-in';
const sessionKey = 'wayline:wikimedia-session';
const resumeKey = 'wayline:wikimedia-resume';
const settings = contribute.wikimedia;
const base = new URL(import.meta.env.BASE_URL, document.baseURI);

export const clientId = String(siteClientId('wikimedia') ?? import.meta.env.VITE_WIKIMEDIA_CLIENT_ID ?? settings.clientId ?? '').trim();
export const commonsApi = settings.commonsApi;
export const wikidataApi = settings.wikidataApi;

export function uploadsEnabled() {
  return Boolean(clientId) && 'crypto' in window && 'subtle' in crypto;
}

/** Whether this site has no Wikimedia app, so people add photos on Commons' own upload page. */
export function uploadsOnCommons() {
  return !clientId;
}

function redirectUri() {
  const configured = String(import.meta.env.VITE_WIKIMEDIA_REDIRECT_URI ?? settings.redirectUri ?? '').trim();
  const url = new URL(configured || base.href);
  url.search = '';
  url.hash = '';
  return url.href;
}

function storage() {
  try { return window.sessionStorage; } catch { return; }
}

function read<T>(key: string): T | undefined {
  try {
    const value = storage()?.getItem(key);
    return value ? JSON.parse(value) as T : undefined;
  } catch { return; }
}

function write(key: string, value?: unknown) {
  try {
    if (value === undefined) storage()?.removeItem(key);
    else storage()?.setItem(key, JSON.stringify(value));
  } catch { /* Private browsing can block storage; sign-in then lasts for the page only. */ }
}

function base64Url(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

function randomText(size = 32) {
  return base64Url(crypto.getRandomValues(new Uint8Array(size)));
}

async function challenge(verifier: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  return base64Url(new Uint8Array(digest));
}

/** Sends the visitor to Wikimedia to approve Wayline, then back to the same place. */
export async function beginSignIn(returnHash: string, place?: string) {
  const verifier = randomText(48);
  const state = randomText(24);
  write(pendingKey, { state, verifier, hash: returnHash, place, created: Date.now() } satisfies PendingSignIn);
  const url = new URL(settings.authorizeUrl);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri(),
    state,
    code_challenge: await challenge(verifier),
    code_challenge_method: 'S256',
  }).toString();
  location.assign(url.href);
}

export function currentSession(): WikimediaSession | undefined {
  const stored = read<StoredSession>(sessionKey);
  if (!stored?.token || !stored.username || stored.expires - 60_000 < Date.now()) return;
  return { token: stored.token, username: stored.username };
}

export function signOut() {
  write(sessionKey);
}

/** True once, for the place whose upload dialog should reopen after returning from Wikimedia. */
export function resumesUploadFor(place: string) {
  if (read<string>(resumeKey) !== place) return false;
  write(resumeKey);
  return true;
}

export function commonsUrl(parameters: Record<string, string>, signedIn: boolean) {
  const url = new URL(commonsApi);
  url.search = new URLSearchParams({ format: 'json', formatversion: '2', errorformat: 'plaintext', ...parameters }).toString();
  // Wikimedia's Action API needs crossorigin for token-authenticated cross-site calls and origin=* for anonymous ones.
  if (signedIn) url.searchParams.set('crossorigin', '');
  else url.searchParams.set('origin', '*');
  return url;
}

export function apiHeaders(session?: WikimediaSession) {
  const headers: Record<string, string> = { 'Api-User-Agent': 'Wayline/1.0 (https://github.com/Bishop-V/Wayline)' };
  if (session) headers.Authorization = 'Bearer ' + session.token;
  return headers;
}

async function fetchUsername(token: string) {
  const response = await fetch(commonsUrl({ action: 'query', meta: 'userinfo' }, true), {
    headers: apiHeaders({ token, username: '' }), credentials: 'omit', referrerPolicy: 'no-referrer',
  });
  const body = await response.json().catch(() => undefined) as { query?: { userinfo?: { name?: string; anon?: boolean } } } | undefined;
  const user = body?.query?.userinfo;
  if (!response.ok || !user?.name || user.anon) throw new Error('Wikimedia did not confirm your account. Please sign in again.');
  return user.name;
}

// The token path from before this site ran a Wayline server, tried when the server isn't there.
const legacyTokenUrl = 'api/wikimedia/oauth2/access_token';

/**
 * Whether the Wayline server's token route wasn't there to finish the sign-in, so the older
 * route should be tried. Only answers that show the code wasn't used count: no answer at all, a
 * 404 (no server, or one that hasn't set this site's Wikimedia app), a 502 or 503 from the proxy,
 * or a page that isn't JSON from a site without the server. Any other answer stands, since the
 * server may already have spent the one-time code.
 */
export function needsLegacyRoute(response: Pick<Response, 'status' | 'headers'> | undefined) {
  if (!response) return true;
  if ([404, 502, 503].includes(response.status)) return true;
  return response.status < 500 && !response.headers.get('Content-Type')?.includes('json');
}

async function postToken(url: string, form: URLSearchParams) {
  return fetch(new URL(url, base), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: form,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
}

async function exchange(code: string, pending: PendingSignIn): Promise<WikimediaSession> {
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: clientId,
    redirect_uri: redirectUri(),
    code_verifier: pending.verifier,
  });
  let response = await postToken(settings.tokenUrl, form).catch(() => undefined);
  if (needsLegacyRoute(response) && settings.tokenUrl !== legacyTokenUrl) response = await postToken(legacyTokenUrl, form);
  if (!response) throw new Error('Wikimedia sign-in did not finish. Please try again.');
  const body = await response.json().catch(() => undefined) as { access_token?: string; expires_in?: number } | undefined;
  if (!response.ok || !body?.access_token) throw new Error('Wikimedia sign-in did not finish. Please try again.');
  const expires = Date.now() + Math.max(60, Number(body.expires_in) || 4 * 3600) * 1000;
  const username = await fetchUsername(body.access_token);
  write(sessionKey, { token: body.access_token, expires, username } satisfies StoredSession);
  return { token: body.access_token, username };
}

function completeReturn(): Promise<WikimediaSession> | undefined {
  const params = new URLSearchParams(location.search);
  const state = params.get('state');
  if (!state || !(params.has('code') || params.has('error'))) return;
  const pending = read<PendingSignIn>(pendingKey);
  if (!pending || pending.state !== state) return;
  write(pendingKey);
  // Put the address back the way it was before sign-in, so the shared place link reopens.
  const url = new URL(location.href);
  url.search = '';
  url.hash = pending.hash;
  history.replaceState(history.state, '', url.href);
  if (pending.place) write(resumeKey, pending.place);
  const code = params.get('code');
  if (!code) {
    return Promise.reject(new Error(params.get('error') === 'access_denied'
      ? 'Wikimedia sign-in was cancelled.' : 'Wikimedia sign-in did not finish. Please try again.'));
  }
  if (Date.now() - pending.created > 30 * 60_000) return Promise.reject(new Error('Wikimedia sign-in took too long. Please try again.'));
  return exchange(code, pending);
}

/** Runs at startup, before the app reads the address, so a returning visitor lands back on their place. */
export const signInReturn = uploadsEnabled() ? completeReturn() : undefined;
signInReturn?.catch(() => {});
