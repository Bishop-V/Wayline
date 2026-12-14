// Uploads a contributor's own photo to Wikimedia Commons with their own account.
import { structuredData } from './commons-file';
import { apiHeaders, commonsUrl, signOut, type WikimediaSession } from './wikimedia-auth';

export type UploadResult =
  | { kind: 'done'; title: string; page: string }
  | { kind: 'warning'; messages: string[]; duplicate?: string; rename: boolean };

type ApiError = { code?: string; text?: string };
type ApiBody = {
  errors?: ApiError[];
  query?: { tokens?: { csrftoken?: string }; pages?: { pageid?: number; missing?: boolean }[] };
  upload?: {
    result?: string;
    filename?: string;
    warnings?: Record<string, unknown>;
    imageinfo?: { descriptionurl?: string };
  };
};

export class SignInExpired extends Error {}

const uploadsKey = 'wayline:commons-uploads';

const errorMessages: Record<string, string> = {
  permissiondenied: 'Your Wikimedia account cannot upload to Commons yet. Commons may limit new accounts; uploading once through commons.wikimedia.org can help.',
  'filetype-banned': 'Commons does not accept this file type. Choose a JPEG, PNG, or WebP photo.',
  'verification-error': 'Commons could not verify this file. Try exporting the photo again as a JPEG.',
  'empty-file': 'The photo file is empty.',
  'file-too-large': 'The photo is too large to upload from here.',
  'fileexists-no-change': 'This exact photo is already on Commons.',
  ratelimited: 'Commons is limiting uploads from your account right now. Please try again later.',
  readonly: 'Commons is in read-only mode for maintenance. Please try again later.',
  blocked: 'Your Wikimedia account is blocked from uploading.',
  autoblocked: 'Your connection is blocked from uploading to Commons.',
};

function expired(code?: string, status?: number) {
  return status === 401 || code === 'badtoken' || code === 'notloggedin' || Boolean(code?.startsWith('mwoauth'));
}

async function call(url: URL, session: WikimediaSession, body?: FormData) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    body,
    headers: apiHeaders(session),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
  });
  const data = await response.json().catch(() => undefined) as ApiBody | undefined;
  const error = data?.errors?.[0];
  if (expired(error?.code, response.status)) {
    signOut();
    throw new SignInExpired('Your Wikimedia sign-in has ended. Please sign in again.');
  }
  if (error) throw new Error(errorMessages[error.code ?? ''] ?? error.text ?? 'Commons did not accept the upload.');
  if (!response.ok || !data) throw new Error('Commons could not be reached. Please try again.');
  return data;
}

async function csrfToken(session: WikimediaSession) {
  const data = await call(commonsUrl({ action: 'query', meta: 'tokens', type: 'csrf' }, true), session);
  const token = data.query?.tokens?.csrftoken;
  if (!token || token === '+\\') throw new SignInExpired('Your Wikimedia sign-in has ended. Please sign in again.');
  return token;
}

const renameMessage = 'Commons already has a file with this name, or the name is not allowed. Please change the file name.';

function warningMessages(warnings: Record<string, unknown>) {
  const messages: string[] = [];
  let duplicate: string | undefined;
  let rename = false;
  for (const [code, value] of Object.entries(warnings)) {
    if (code === 'duplicate') {
      const titles = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
      duplicate = titles[0];
      messages.push('This exact photo is already on Commons' + (duplicate ? ' as ' + duplicate.replaceAll('_', ' ') : '') + '.');
    } else if (code === 'duplicate-archive') {
      messages.push('This exact photo was uploaded to Commons before and then deleted. Please check the Commons rules before trying again.');
    } else if (['exists', 'exists-normalized', 'page-exists', 'was-deleted', 'thumb', 'thumb-name', 'bad-prefix', 'badfilename'].includes(code)) {
      rename = true;
      if (!messages.includes(renameMessage)) messages.push(renameMessage);
    } else {
      messages.push('Commons raised a warning about this upload (' + code + ').');
    }
  }
  return { messages, duplicate, rename };
}
export async function uploadToCommons(session: WikimediaSession, file: Blob, filename: string, text: string, comment: string): Promise<UploadResult> {
  const token = await csrfToken(session);
  const form = new FormData();
  form.set('filename', filename);
  form.set('text', text);
  form.set('comment', comment);
  form.set('token', token);
  form.set('file', file, filename);
  const data = await call(commonsUrl({ action: 'upload' }, true), session, form);
  const upload = data.upload;
  if (upload?.result === 'Success' && upload.filename) {
    const title = 'File:' + upload.filename.replaceAll('_', ' ');
    const page = upload.imageinfo?.descriptionurl
      ?? 'https://commons.wikimedia.org/wiki/' + encodeURIComponent(title.replaceAll(' ', '_'));
    return { kind: 'done', title, page };
  }
  if (upload?.result === 'Warning' && upload.warnings) return { kind: 'warning', ...warningMessages(upload.warnings) };
  throw new Error('Commons did not finish the upload. Please try again.');
}

/** Adds a caption and, for places on Wikidata, a "depicts" statement. The photo is already public, so failures are ignored. */
export async function describeUpload(session: WikimediaSession, title: string, caption: string, wikidata?: string) {
  const data = structuredData(caption, wikidata);
  if (!data) return false;
  try {
    const page = await call(commonsUrl({ action: 'query', titles: title }, true), session);
    const id = page.query?.pages?.[0]?.pageid;
    if (!id) return false;
    const form = new FormData();
    form.set('id', 'M' + id);
    form.set('data', JSON.stringify(data));
    form.set('summary', 'Caption' + (data.claims ? ' and depicted place' : '') + ' added with Wayline');
    form.set('token', await csrfToken(session));
    await call(commonsUrl({ action: 'wbeditentity' }, true), session, form);
    return true;
  } catch { return false; }
}

type RememberedUploads = Record<string, { title: string; at: number }[]>;

function readUploads(): RememberedUploads {
  try { return JSON.parse(localStorage.getItem(uploadsKey) ?? '{}') as RememberedUploads; } catch { return {}; }
}

/** Remembers this browser's own uploads so they show on the place right away, before Commons indexes them. */
export function rememberUpload(place: string, title: string) {
  const uploads = readUploads();
  uploads[place] = [{ title, at: Date.now() }, ...(uploads[place] ?? []).filter((item) => item.title !== title)].slice(0, 12);
  const entries = Object.entries(uploads).sort(([, a], [, b]) => (b[0]?.at ?? 0) - (a[0]?.at ?? 0)).slice(0, 50);
  try { localStorage.setItem(uploadsKey, JSON.stringify(Object.fromEntries(entries))); } catch { /* Storage is optional. */ }
}

export function rememberedUploads(place: string) {
  return (readUploads()[place] ?? []).map((item) => item.title).filter((title) => title.startsWith('File:'));
}
