// OpenStreetMap sign-in, Notes and small tag edits, run in the browser.
// Sign-in uses OAuth 2.0 with PKCE, so Wayline never sees a password and needs no server secret. When the server runs
// Wayline accounts, it finishes the sign-in so it can sign the person in to Wayline too; edits still go from the browser.
import settings from '../config/contributions.json';
import type { WaylineAccount } from './account-api';
import { siteClientId } from './client-ids';
import type { JsonElement } from './editor/osm-graph';
import { lookupTimeLimit, mapDataTimeLimit, timeLimit } from './time-limit';

export type Point = [number, number];
export type OsmUser = { id: number; name: string };
export type TagChanges = Record<string, string | null>;
export type TagDifference = { key: string; from?: string; to?: string };
export type LoadedElement = { feature: string; element: Element; tags: Record<string, string>; version: number };
type Session = { token: string; user: OsmUser; server: string };
type PendingLogin = {
  state: string; verifier: string; returnTo: string; popup: boolean; server: string; expires: number; link?: boolean;
  /** Started from the account dialog, to sign in to Wayline rather than only to edit OpenStreetMap. */
  account?: boolean;
};
/** note says why a sign-in for a Wayline account ended as an OpenStreetMap sign-in for editing only. */
export type LoginMessage = { type: 'signed-in' | 'signed-out' | 'failed'; error?: string; note?: string };

/** Said when this server can't sign in to Wayline accounts with OpenStreetMap, so the sign-in was for editing only. */
export const editingOnlyNote = 'This Wayline server can’t sign in to accounts with OpenStreetMap yet, so you’re only signed in to OpenStreetMap, for editing.';

const env = import.meta.env as Record<string, string | undefined>;
const base = new URL(import.meta.env.BASE_URL, document.baseURI);
const trim = (value: string) => value.trim().replace(/\/+$/, '');
type Settings = typeof settings & {
  testWebsite?: string; testApi?: string; testClientId?: string; addPlaces?: boolean; movePlaces?: boolean; placeQuestions?: boolean; fullEditor?: boolean;
};
const config: Settings = settings;
const testServerKey = 'wayline-osm-server';

/**
 * Opening Wayline with ?osm=test sends every OpenStreetMap request in that browser to the development server
 * (master.apis.dev.openstreetmap.org), where edits are thrown away. ?osm=live switches back.
 */
function chooseTestServer() {
  try {
    const choice = new URLSearchParams(location.search).get('osm');
    if (choice === 'test' || choice === 'dev') localStorage.setItem(testServerKey, 'test');
    else if (choice === 'live') localStorage.removeItem(testServerKey);
    return localStorage.getItem(testServerKey) === 'test';
  } catch { return false; }
}

export const testServer = chooseTestServer();
export const osmWebsite = trim(testServer ? config.testWebsite || 'https://master.apis.dev.openstreetmap.org'
  : env.VITE_OSM_WEBSITE || settings.osmWebsite);
export const osmApi = trim(testServer ? config.testApi || 'https://master.apis.dev.openstreetmap.org'
  : env.VITE_OSM_API || settings.osmApi);
/** The main OpenStreetMap server, where Wayline accounts link, even while ?osm=test sends edits elsewhere. */
export const accountOsmWebsite = trim(env.VITE_OSM_WEBSITE || settings.osmWebsite);
const clientId = (testServer ? env.VITE_OSM_TEST_CLIENT_ID || config.testClientId || '' 
  : siteClientId('osm') || env.VITE_OSM_CLIENT_ID || settings.clientId).trim();
export const contributionsEnabled = settings.enabled !== false;
/** Adding and moving places stay off on the live map until they have been tried on the test server. */
export const addPlacesEnabled = contributionsEnabled && (testServer || config.addPlaces === true);
export const movePlacesEnabled = contributionsEnabled && (testServer || config.movePlaces === true);
/** Questions that fit the kind of place (cuisine, outdoor seating) in Suggest an edit. */
export const placeQuestionsEnabled = contributionsEnabled && (testServer || config.placeQuestions === true);
/** The full map editor: any feature, new lines and areas, a review before saving. */
export const fullEditorEnabled = contributionsEnabled && (testServer || config.fullEditor === true);
export const notesEnabled = contributionsEnabled && settings.notes !== false;
export const loginAvailable = contributionsEnabled && clientId !== '';
export const staleAfterDays = settings.staleAfterDays || 365;
export const redirectUri = new URL('osm-login.html', base).href;
const scope = 'read_prefs write_api write_notes';
const sessionKey = 'wayline-osm-session';
const pendingKey = 'wayline-osm-login';
const channelName = 'wayline-osm-login';
const osmReference = /^(node|way|relation)\/(\d+)$/;

export class OsmError extends Error {
  constructor(readonly status: number, text: string) {
    super(text);
  }
}

function readJson<T>(storage: Storage, key: string): T | undefined {
  try {
    const value = storage.getItem(key);
    return value ? JSON.parse(value) as T : undefined;
  } catch { return; }
}

function readSession() {
  const session = readJson<Session>(localStorage, sessionKey);
  return session?.server === osmApi && session.token ? session : undefined;
}

export function signedInUser() {
  return loginAvailable ? readSession()?.user : undefined;
}

function broadcast(message: LoginMessage) {
  try {
    const channel = new BroadcastChannel(channelName);
    channel.postMessage(message);
    channel.close();
  } catch { /* Older browsers still get the storage event. */ }
}

export function onSessionChange(listener: (message: LoginMessage) => void) {
  let channel: BroadcastChannel | undefined;
  try {
    channel = new BroadcastChannel(channelName);
    channel.onmessage = (event: MessageEvent<LoginMessage>) => listener(event.data);
  } catch { channel = undefined; }
  const storage = (event: StorageEvent) => {
    if (!channel && event.key === sessionKey) listener({ type: event.newValue ? 'signed-in' : 'signed-out' });
  };
  window.addEventListener('storage', storage);
  return () => {
    channel?.close();
    window.removeEventListener('storage', storage);
  };
}

function base64Url(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function codeChallenge(verifier: string) {
  return base64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/**
 * Starts sign-in. Call it straight from a click so the browser allows the sign-in window.
 * With link, the OpenStreetMap account is also linked to the Wayline account that is signed in. With account, the
 * sign-in is meant for a Wayline account, so the person hears if the server can only sign them in for editing.
 */
export function signIn(returnTo = location.href, { link = false, account = false } = {}) {
  if (!loginAvailable) throw new Error('OpenStreetMap sign-in is not set up on this server.');
  const popup = window.open('', 'wayline-osm-login', 'popup,width=560,height=720');
  const state = base64Url(crypto.getRandomValues(new Uint8Array(16)));
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(32)));
  const pending: PendingLogin = {
    state, verifier, returnTo, popup: Boolean(popup), server: osmApi, expires: Date.now() + 15 * 60_000, link, account,
  };
  localStorage.setItem(pendingKey, JSON.stringify(pending));
  return codeChallenge(verifier).then((challenge) => {
    const authorize = new URL(osmWebsite + '/oauth2/authorize');
    authorize.search = new URLSearchParams({
      response_type: 'code', client_id: clientId, redirect_uri: redirectUri, scope, state,
      code_challenge: challenge, code_challenge_method: 'S256',
    }).toString();
    if (popup) popup.location.href = authorize.href;
    else location.assign(authorize.href);
  }, (error: unknown) => {
    popup?.close();
    throw error;
  });
}

/** Runs on osm-login.html after OpenStreetMap sends the person back. */
export async function completeSignIn(url = new URL(location.href)) {
  const pending = readJson<PendingLogin>(localStorage, pendingKey);
  localStorage.removeItem(pendingKey);
  const params = url.searchParams;
  const fail = (error: string) => {
    broadcast({ type: 'failed', error });
    return { ok: false as const, error, popup: pending?.popup ?? false, returnTo: pending?.returnTo };
  };
  if (params.get('error')) {
    return fail(params.get('error') === 'access_denied' ? 'Sign-in was cancelled.' : 'OpenStreetMap could not sign you in.');
  }
  const code = params.get('code');
  if (!pending || !code || pending.state !== params.get('state') || pending.expires < Date.now() || pending.server !== osmApi) {
    return fail('This sign-in link has expired. Start again from Wayline.');
  }
  try {
    const viaAccounts = testServer ? undefined : await accountSignIn(code, pending);
    if (viaAccounts && 'error' in viaAccounts) return fail(viaAccounts.error);
    if (viaAccounts && !('fallback' in viaAccounts)) {
      const session: Session = { token: viaAccounts.token, user: viaAccounts.user, server: osmApi };
      localStorage.setItem(sessionKey, JSON.stringify(session));
      broadcast({ type: 'signed-in', error: viaAccounts.linkError });
      return {
        ok: true as const, user: session.user, popup: pending.popup, returnTo: pending.returnTo,
        account: viaAccounts.account, linkError: viaAccounts.linkError,
      };
    }
    const response = await fetch(osmWebsite + '/oauth2/token', {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: pending.verifier,
      }),
    });
    if (!response.ok) throw new OsmError(response.status, 'The sign-in could not be completed.');
    const { access_token: token } = await response.json() as { access_token?: string };
    if (!token) throw new Error('The sign-in could not be completed.');
    const details = await fetch(osmApi + '/api/0.6/user/details.json', { headers: { Authorization: 'Bearer ' + token }, signal: timeLimit(lookupTimeLimit) });
    if (!details.ok) throw new OsmError(details.status, 'Your OpenStreetMap account details are unavailable.');
    const { user } = await details.json() as { user: { id: number; display_name: string } };
    const session: Session = { token, user: { id: user.id, name: user.display_name }, server: osmApi };
    localStorage.setItem(sessionKey, JSON.stringify(session));
    // The person asked for a Wayline account and the server answered that it can't give one this way.
    const note = viaAccounts && (pending.account || pending.link) ? editingOnlyNote : undefined;
    broadcast({ type: 'signed-in', note });
    return { ok: true as const, user: session.user, popup: pending.popup, returnTo: pending.returnTo, note };
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'The sign-in could not be completed.');
  }
}

type AccountSignIn = { token: string; user: OsmUser; account: WaylineAccount | null; linkError?: string } | { error: string } | { fallback: true };

/**
 * Hands the one-time code to Wayline's accounts service, which finishes the sign-in with OpenStreetMap and signs the
 * person in to Wayline. Returns undefined when this server has no accounts, and { fallback } when its accounts can't
 * sign in with OpenStreetMap; either way the browser finishes the sign-in alone.
 */
async function accountSignIn(code: string, pending: PendingLogin): Promise<AccountSignIn | undefined> {
  let response: Response;
  try {
    response = await fetch(new URL('api/account/osm', base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, verifier: pending.verifier, redirectUri, server: osmApi, link: pending.link === true }),
    });
  } catch { return; }
  if (!response.headers.get('X-Wayline-Accounts')) return;
  const body = await response.json().catch(() => ({})) as Partial<AccountSignIn> & { error?: string; fallback?: boolean };
  if (body.fallback) return { fallback: true };
  if (!response.ok || !('token' in body) || !body.token || !body.user) return { error: body.error || 'The sign-in could not be completed.' };
  return { token: body.token, user: body.user, account: body.account ?? null, linkError: body.linkError };
}

export async function signOut() {
  const session = readSession();
  localStorage.removeItem(sessionKey);
  broadcast({ type: 'signed-out' });
  if (!session) return;
  await fetch(osmWebsite + '/oauth2/revoke', {
    method: 'POST', body: new URLSearchParams({ token: session.token, client_id: clientId }),
  }).catch(() => undefined);
}

async function request(path: string, init: RequestInit = {}, signedIn = true, limit = lookupTimeLimit) {
  const headers = new Headers(init.headers);
  const session = signedIn && loginAvailable ? readSession() : undefined;
  if (signedIn && !session) throw new OsmError(401, 'Sign in to OpenStreetMap first.');
  if (session) headers.set('Authorization', 'Bearer ' + session.token);
  // Reads have a time limit; an upload doesn't, as one that timed out might still have been saved.
  const reading = !init.method || init.method === 'GET';
  const signal = reading ? timeLimit(limit, init.signal ?? undefined) : init.signal;
  const response = await fetch(osmApi + path, { ...init, headers, signal });
  if (response.status === 401 && session) {
    localStorage.removeItem(sessionKey);
    broadcast({ type: 'signed-out' });
  }
  if (!response.ok) throw new OsmError(response.status, (await response.text().catch(() => '')).slice(0, 300));
  return response;
}

/** The signed-in person's own OpenStreetMap preferences, which only they can read. */
export async function ownPreferences() {
  const response = await request('/api/0.6/user/preferences.json');
  const data = await response.json() as { preferences?: Record<string, string> };
  return data.preferences ?? {};
}

/** Leaves a public OpenStreetMap Note. Notes from people who are not signed in are anonymous. */
export async function createNote([lon, lat]: Point, text: string) {
  const body = new URLSearchParams({ lat: lat.toFixed(7), lon: lon.toFixed(7), text });
  const response = await request('/api/0.6/notes.json', { method: 'POST', body }, Boolean(signedInUser()));
  const data = await response.json() as { properties?: { id?: number } };
  const id = data.properties?.id;
  return { id, url: id ? osmWebsite + '/note/' + id : undefined };
}

export function noteFormUrl([lon, lat]: Point) {
  return osmWebsite + '/note/new#map=19/' + lat + '/' + lon;
}

export function editorUrl(feature: string) {
  const match = osmReference.exec(feature);
  const url = new URL(osmWebsite + '/edit');
  if (match) url.searchParams.set(match[1], match[2]);
  return url.href;
}

export function featureUrl(feature: string) {
  return osmWebsite + '/' + feature;
}

function tagsOf(element: Element) {
  const tags: Record<string, string> = {};
  for (const tag of element.querySelectorAll(':scope > tag')) tags[tag.getAttribute('k') ?? ''] = tag.getAttribute('v') ?? '';
  return tags;
}

/** Reads the current version of a feature, so edits start from what is on OpenStreetMap now. */
export async function loadElement(feature: string): Promise<LoadedElement> {
  const match = osmReference.exec(feature);
  if (!match) throw new Error('This place is not linked to OpenStreetMap.');
  const response = await request('/api/0.6/' + feature, {}, false).catch((error: unknown) => {
    if (error instanceof OsmError && error.status === 410) throw new Error('This place was removed from OpenStreetMap.');
    throw error;
  });
  const xml = new DOMParser().parseFromString(await response.text(), 'application/xml');
  const element = xml.querySelector(`osm > ${match[1]}[id="${match[2]}"]`);
  if (!element || element.getAttribute('visible') === 'false') throw new Error('This place was removed from OpenStreetMap.');
  return { feature, element, tags: tagsOf(element), version: Number(element.getAttribute('version')) };
}

/** Lists the tag changes that would actually alter the feature. Empty values remove a tag. */
export function tagDifferences(current: Record<string, string>, changes: TagChanges): TagDifference[] {
  const differences: TagDifference[] = [];
  for (const [key, raw] of Object.entries(changes)) {
    const value = raw?.trim() || undefined;
    const from = Object.hasOwn(current, key) ? current[key] : undefined;
    if (value !== from) differences.push({ key, from, to: value });
  }
  return differences;
}

const keptAttributes = new Set(['id', 'version', 'lat', 'lon']);

export function modifiedElement(loaded: LoadedElement, differences: TagDifference[], changeset: number) {
  const element = loaded.element.cloneNode(true) as Element;
  for (const name of element.getAttributeNames()) {
    if (!keptAttributes.has(name)) element.removeAttribute(name);
  }
  element.setAttribute('changeset', String(changeset));
  const keys = new Set(differences.map(({ key }) => key));
  for (const tag of [...element.querySelectorAll(':scope > tag')]) {
    if (keys.has(tag.getAttribute('k') ?? '')) tag.remove();
  }
  for (const { key, to } of differences) {
    if (to === undefined) continue;
    const tag = element.ownerDocument.createElementNS(null, 'tag');
    tag.setAttribute('k', key);
    tag.setAttribute('v', to);
    element.append(tag);
  }
  return element;
}

const xmlDocument = (source: string) => new DOMParser().parseFromString(source, 'application/xml');

function changesetXml(tags: Record<string, string>) {
  const xml = xmlDocument('<osm/>');
  const changeset = xml.createElementNS(null, 'changeset');
  for (const [k, v] of Object.entries(tags)) {
    const tag = xml.createElementNS(null, 'tag');
    tag.setAttribute('k', k);
    tag.setAttribute('v', v);
    changeset.append(tag);
  }
  xml.documentElement.append(changeset);
  return new XMLSerializer().serializeToString(xml);
}

function osmChangeXml(element: Element) {
  const xml = xmlDocument('<osmChange version="0.6" generator="Wayline"/>');
  const modify = xml.createElementNS(null, 'modify');
  modify.append(xml.importNode(element, true));
  xml.documentElement.append(modify);
  return new XMLSerializer().serializeToString(xml);
}

type ChangesetTags = { comment: string; survey: boolean; extra?: Record<string, string>; conflict?: string };

const placeConflict = 'Someone changed this place on OpenStreetMap a moment ago. Open it again to see the new details.';

/** Opens a changeset of its own, uploads one change and closes it, all under the signed-in account. */
async function uploadChange({ comment, survey, extra, conflict = placeConflict }: ChangesetTags, change: (changeset: number) => string) {
  const tags: Record<string, string> = { created_by: 'Wayline', comment: comment.trim().slice(0, 255) };
  if (survey) tags.source = 'survey';
  for (const [key, value] of Object.entries(extra ?? {})) if (value.trim()) tags[key] = value.trim().slice(0, 255);
  if (navigator.language) tags.locale = navigator.language;
  const xmlHeaders = { 'Content-Type': 'text/xml; charset=utf-8' };
  const id = Number(await (await request('/api/0.6/changeset/create', {
    method: 'PUT', headers: xmlHeaders, body: changesetXml(tags),
  })).text());
  if (!Number.isSafeInteger(id)) throw new Error('OpenStreetMap did not open a changeset.');
  try {
    const response = await request('/api/0.6/changeset/' + id + '/upload', {
      method: 'POST', headers: xmlHeaders, body: change(id),
    }).catch((error: unknown) => {
      if (error instanceof OsmError && error.status === 409) throw new Error(conflict);
      throw error;
    });
    return { changeset: id, url: osmWebsite + '/changeset/' + id, diff: await response.text().catch(() => '') };
  } finally {
    await request('/api/0.6/changeset/' + id + '/close', { method: 'PUT' }).catch(() => undefined);
  }
}

/** Uploads one feature's tag changes in a changeset of its own, under the signed-in account. */
export async function saveTags(loaded: LoadedElement, changes: TagChanges, comment: string, survey: boolean) {
  const differences = tagDifferences(loaded.tags, changes);
  if (!differences.length) return { changed: false as const };
  const result = await uploadChange({ comment, survey }, (id) => osmChangeXml(modifiedElement(loaded, differences, id)));
  return { changed: true as const, changeset: result.changeset, url: result.url, differences };
}

const coordinate = (value: number) => value.toFixed(7);

/** The osmChange document that creates one tagged point. */
export function newNodeXml([lon, lat]: Point, tags: Record<string, string>, changeset: number) {
  const xml = xmlDocument('<osmChange version="0.6" generator="Wayline"/>');
  const create = xml.createElementNS(null, 'create');
  const node = xml.createElementNS(null, 'node');
  node.setAttribute('id', '-1');
  node.setAttribute('lat', coordinate(lat));
  node.setAttribute('lon', coordinate(lon));
  node.setAttribute('changeset', String(changeset));
  for (const [k, v] of Object.entries(tags)) {
    const value = v.trim();
    if (!k || !value) continue;
    const tag = xml.createElementNS(null, 'tag');
    tag.setAttribute('k', k);
    tag.setAttribute('v', value.slice(0, 255));
    node.append(tag);
  }
  create.append(node);
  xml.documentElement.append(create);
  return new XMLSerializer().serializeToString(xml);
}

/** Reads the id OpenStreetMap gave a new feature from the upload's diff result. */
export function createdFeature(diff: string) {
  const result = new DOMParser().parseFromString(diff, 'application/xml');
  const node = result.querySelector('diffResult > node[old_id="-1"]');
  const id = node?.getAttribute('new_id');
  return id && /^\d+$/.test(id) ? 'node/' + id : undefined;
}

/** Adds a new place as a single point, in a changeset of its own, under the signed-in account. */
export async function createPlace(point: Point, tags: Record<string, string>, comment: string, survey: boolean) {
  const result = await uploadChange({ comment, survey }, (id) => newNodeXml(point, tags, id));
  const feature = createdFeature(result.diff);
  return { changeset: result.changeset, url: result.url, feature, featureUrl: feature ? featureUrl(feature) : undefined };
}

/** The point a loaded node sits on now. Ways and relations have no single point to move. */
export function nodePoint(loaded: LoadedElement): Point | undefined {
  if (!loaded.feature.startsWith('node/')) return;
  const lon = Number(loaded.element.getAttribute('lon'));
  const lat = Number(loaded.element.getAttribute('lat'));
  return Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : undefined;
}

/** The osmChange document that moves one node, keeping its tags and the version that was loaded. */
export function movedNodeXml(loaded: LoadedElement, [lon, lat]: Point, changeset: number) {
  const element = modifiedElement(loaded, [], changeset);
  element.setAttribute('lat', coordinate(lat));
  element.setAttribute('lon', coordinate(lon));
  return osmChangeXml(element);
}

/** Moves a place that is a single point, in a changeset of its own, under the signed-in account. */
export async function movePlace(loaded: LoadedElement, point: Point, comment: string, survey: boolean) {
  if (!nodePoint(loaded)) throw new Error('Only places drawn as a single point can be moved here.');
  return uploadChange({ comment, survey }, (id) => movedNodeXml(loaded, point, id));
}

export type NearbyFeature = { feature: string; point: Point; tags: Record<string, string>; distance: number };
type MapElement = { type: 'node' | 'way' | 'relation'; id: number; lat?: number; lon?: number; nodes?: number[]; tags?: Record<string, string> };

/** Distance in metres between two points, close enough for a few hundred metres. */
export function metresBetween([lon1, lat1]: Point, [lon2, lat2]: Point) {
  const x = (lon2 - lon1) * Math.cos(((lat1 + lat2) / 2) * Math.PI / 180);
  return Math.hypot(x, lat2 - lat1) * 111_320;
}

/** Tagged features from an OpenStreetMap map download, with ways placed at the middle of their points. */
export function taggedFeatures(elements: MapElement[], center: Point, metres: number) {
  const nodes = new Map<number, Point>();
  for (const item of elements) if (item.type === 'node' && item.lat !== undefined && item.lon !== undefined) nodes.set(item.id, [item.lon, item.lat]);
  const found: NearbyFeature[] = [];
  for (const item of elements) {
    if (!item.tags || item.type === 'relation') continue;
    let point: Point | undefined;
    if (item.type === 'node') point = nodes.get(item.id);
    else {
      const corners = (item.nodes ?? []).map((id) => nodes.get(id)).filter((corner) => corner !== undefined);
      if (corners.length) point = [corners.reduce((sum, [x]) => sum + x, 0) / corners.length, corners.reduce((sum, [, y]) => sum + y, 0) / corners.length];
    }
    if (!point) continue;
    const distance = metresBetween(center, point);
    if (distance <= metres) found.push({ feature: item.type + '/' + item.id, point, tags: item.tags, distance });
  }
  return found.sort((a, b) => a.distance - b.distance);
}

/** Reads what OpenStreetMap has right now within a short distance of a point, to spot duplicates. */
export async function featuresNear([lon, lat]: Point, metres = 60) {
  const dLat = metres / 111_320;
  const dLon = dLat / Math.max(0.2, Math.cos(lat * Math.PI / 180));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat].map(coordinate).join(',');
  const response = await request('/api/0.6/map.json?bbox=' + bbox, {}, false, mapDataTimeLimit);
  const { elements } = await response.json() as { elements?: MapElement[] };
  return taggedFeatures(elements ?? [], [lon, lat], metres);
}

export function contributionError(error: unknown) {
  if (error instanceof OsmError) {
    if (error.status === 401 || error.status === 403) return 'OpenStreetMap needs you to sign in again.';
    if (error.status === 429) return 'OpenStreetMap is limiting requests right now. Try again in a few minutes.';
    if (error.status >= 500) return 'OpenStreetMap is unavailable right now. Try again later.';
    return error.message || 'OpenStreetMap did not accept the change.';
  }
  if (error instanceof TypeError) return 'OpenStreetMap could not be reached. Check your connection.';
  return error instanceof Error ? error.message : 'Something went wrong.';
}

const editorConflict = 'Someone changed part of this on OpenStreetMap while you were editing. Your edits are still here: '
  + 'reload the map data to see their change, then save again.';

/**
 * Uploads the full editor's changes to the test server, reviewed by the person, in one changeset of their own under
 * the signed-in account. The changeset is closed straight after, so every save is its own changeset.
 */
export function uploadEdits(change: (changeset: number) => string, comment: string, survey: boolean, extra: Record<string, string> = {}) {
  if (!testServer) throw new Error('The full map editor can only save on the OpenStreetMap test server for now.');
  return uploadChange({ comment, survey, extra, conflict: editorConflict }, change);
}

export type MapBox = [west: number, south: number, east: number, north: number];

/** Everything OpenStreetMap has in a small box (points, lines, areas and the relations they belong to). */
export async function downloadMap(box: MapBox, signal?: AbortSignal) {
  const response = await request('/api/0.6/map.json?bbox=' + box.map(coordinate).join(','), { signal }, false, mapDataTimeLimit);
  const { elements } = await response.json() as { elements?: JsonElement[] };
  return elements ?? [];
}
