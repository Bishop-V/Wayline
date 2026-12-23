// Keeps saved lists in step across a person's signed-in devices, through their home server's private copy.
//
// The device encrypts every list and every saved place before it leaves it (AES-256-GCM, with the item's id bound
// in), and names each one with an id it derives from the key, so the server holds only ciphertext it can't place.
// The key comes from the home server, which keeps it so a new device gets the lists back after sign-in.
//
// Each list and each entry is one item. A sync reads what changed on the server since the last one, keeps any
// change this device made since then over the server's, and sends this device's changes back. The newest change
// to an item wins, so two devices that edited different places both keep their edits, and order survives because
// every item carries its position.

import type { SavedEntry, SavedList, SavedLists } from './saved-lists';
import { readSavedLists, savedPlaceKey } from './saved-lists';

export type ListRecord =
  | { kind: 'list'; id: string; name: string; description: string; icon: string; color: string; shown: boolean; starter?: string; position: number }
  | { kind: 'entry'; list: string; place: SavedEntry['place']; savedAt: number; note?: string; position: number };

/** Every list and entry as an item, under a key that names it on this device only. */
export function listRecords(state: SavedLists): Map<string, ListRecord> {
  const records = new Map<string, ListRecord>();
  state.lists.forEach((list, position) => {
    const { entries, ...fields } = list;
    records.set('list:' + list.id, { kind: 'list', ...fields, position });
    entries.forEach((entry, index) => {
      records.set(`entry:${list.id}:${savedPlaceKey(entry.place)}`, {
        kind: 'entry', list: list.id, place: entry.place, savedAt: entry.savedAt,
        ...(entry.note ? { note: entry.note } : {}), position: index,
      });
    });
  });
  return records;
}

/** The lists the items make, in their order. Entries of a list that no longer exists are dropped. */
export function listsFromRecords(records: Map<string, ListRecord>): SavedLists {
  const lists = [...records.values()].filter((record) => record.kind === 'list')
    .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const entries = [...records.values()].filter((record) => record.kind === 'entry')
    .sort((a, b) => a.position - b.position || a.savedAt - b.savedAt);
  const stored = {
    version: 1,
    lists: lists.map(({ kind: _kind, position: _position, ...list }) => ({
      ...list,
      entries: entries.filter((entry) => entry.list === list.id)
        .map(({ place, savedAt, note }) => ({ place, savedAt, ...(note ? { note } : {}) })),
    })),
  };
  return readSavedLists(stored, []);
}

const same = (a: ListRecord | undefined, b: string | undefined) => (a === undefined ? undefined : JSON.stringify(a)) === b;

/**
 * Puts the server's changes into this device's items. A change this device made since the last sync, which the
 * server hasn't seen yet, is kept over the server's. Returns the items to keep and the changes to send.
 */
export function mergeRecords(local: Map<string, ListRecord>, known: Map<string, string>, remote: Map<string, ListRecord | null>) {
  const next = new Map(local);
  const base = new Map(known);
  for (const [key, record] of remote) {
    if (record) base.set(key, JSON.stringify(record));
    else base.delete(key);
    if (!same(local.get(key), known.get(key))) continue;
    if (record) next.set(key, record);
    else next.delete(key);
  }
  // A list removed elsewhere takes its entries with it.
  const lists = new Set([...next.values()].flatMap((record) => record.kind === 'list' ? [record.id] : []));
  for (const [key, record] of next) if (record.kind === 'entry' && !lists.has(record.list)) next.delete(key);
  const push = new Map<string, ListRecord | null>();
  for (const [key, record] of next) if (!same(record, base.get(key))) push.set(key, record);
  for (const key of base.keys()) if (!next.has(key)) push.set(key, null);
  return { next, push };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function base64url(bytes: Uint8Array) {
  let text = '';
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string) {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** The account's key, split into one for encrypting items and one for naming them. */
export async function syncCrypto(key: string) {
  const raw = await crypto.subtle.importKey('raw', fromBase64url(key), 'HKDF', false, ['deriveKey']);
  const derive = (info: string, algorithm: AesKeyGenParams | HmacKeyGenParams, uses: KeyUsage[]) => crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode(info) }, raw, algorithm, false, uses);
  const sealing = await derive('wayline list sync v1: items', { name: 'AES-GCM', length: 256 }, ['encrypt', 'decrypt']);
  const naming = await derive('wayline list sync v1: ids', { name: 'HMAC', hash: 'SHA-256', length: 256 }, ['sign']);
  return {
    /** The id the server knows an item by, which only this account's devices can work out. */
    async itemId(name: string) {
      const mac = new Uint8Array(await crypto.subtle.sign('HMAC', naming, encoder.encode(name)));
      return base64url(mac.slice(0, 24));
    },
    async seal(itemId: string, value: unknown) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const sealed = new Uint8Array(await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: encoder.encode(itemId) }, sealing, encoder.encode(JSON.stringify(value))));
      const out = new Uint8Array(iv.length + sealed.length);
      out.set(iv);
      out.set(sealed, iv.length);
      return base64url(out);
    },
    async open(itemId: string, data: string): Promise<unknown> {
      const bytes = fromBase64url(data);
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes.slice(0, 12), additionalData: encoder.encode(itemId) }, sealing, bytes.slice(12));
      return JSON.parse(decoder.decode(plain));
    },
  };
}

type Change = { item: string; seq: number; data: string | null };
type Changes = { changes: Change[]; latest: number; more: boolean };
type SyncState = { seq: number; known: Record<string, string> };

export type ListSyncHost = {
  /** This server's v1 API, as a base address. */
  api: URL;
  current(): SavedLists;
  replace(next: SavedLists): void;
  read(key: string): unknown;
  store(key: string, value: unknown): void;
  /** Says whether the lists are kept in step with the account, for the Saved panel. */
  syncing(on: boolean): void;
  fetch?: typeof fetch;
};

const isRecord = (value: unknown): value is { key: string; record: ListRecord } => Boolean(value && typeof value === 'object'
  && typeof (value as { key?: unknown }).key === 'string' && (value as { record?: { kind?: unknown } }).record
  && ['list', 'entry'].includes(String((value as { record: { kind?: unknown } }).record.kind)));

/** Syncs the lists while an account is signed in on a server that keeps a private copy. */
export function createListSync(host: ListSyncHost) {
  const request = host.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let account: number | undefined;
  let tools: { account: number; crypto: Awaited<ReturnType<typeof syncCrypto>> } | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let timer: number | undefined;
  let unavailable = false;

  async function call<T>(path: string, body?: unknown): Promise<T> {
    const response = await request(new URL(path, host.api), body === undefined
      ? { credentials: 'same-origin', cache: 'no-store' }
      : { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status === 404 || response.status === 401) throw Object.assign(new Error('unavailable'), { status: response.status });
    if (!response.ok) throw new Error('Sync failed with ' + response.status);
    return await response.json() as T;
  }

  async function once(id: number) {
    if (tools?.account !== id) {
      const { key } = await call<{ key: string }>('account/sync-key');
      tools = { account: id, crypto: await syncCrypto(key) };
    }
    const { crypto: keys } = tools;
    const stateKey = 'list-sync:' + id;
    const saved = host.read(stateKey) as SyncState | null;
    const known = new Map(Object.entries(saved?.known ?? {}));
    let since = typeof saved?.seq === 'number' ? saved.seq : 0;
    const local = listRecords(host.current());
    // Item ids for every item this device knows, to place the server's removals.
    const names = new Map<string, string>();
    for (const key of new Set([...known.keys(), ...local.keys()])) names.set(await keys.itemId(key), key);
    const remote = new Map<string, ListRecord | null>();
    for (;;) {
      const page = await call<Changes>(`sync/changes?since=${since}`);
      for (const change of page.changes) {
        if (change.data === null) {
          const key = names.get(change.item);
          if (key) remote.set(key, null);
          continue;
        }
        const opened = await keys.open(change.item, change.data).catch(() => undefined);
        // An item that doesn't open with this account's key, or whose id doesn't match its name, is skipped.
        if (isRecord(opened) && await keys.itemId(opened.key) === change.item) remote.set(opened.key, opened.record);
      }
      since = page.latest;
      if (!page.more) break;
    }
    // The first sync for this account on this device: where the server already has an item, its copy wins, so a
    // new device's untouched starter lists don't undo changes made elsewhere. Items only here are sent.
    if (!saved) for (const key of remote.keys()) if (local.has(key)) known.set(key, JSON.stringify(local.get(key)));
    const { next, push } = mergeRecords(local, known, remote);
    const before = JSON.stringify(host.current());
    const merged = listsFromRecords(next);
    if (JSON.stringify(merged) !== before) host.replace(merged);
    const settled = listRecords(merged);
    let seq = since;
    if (push.size) {
      const changes = [];
      const sent = new Set<string>();
      for (const [key, record] of push) {
        const item = await keys.itemId(key);
        sent.add(item);
        changes.push({ item, data: record ? await keys.seal(item, { key, record }) : null });
      }
      for (let start = 0; start < changes.length; start += 500) {
        const answer = await call<Changes>(`sync/changes?since=${seq}`, { changes: changes.slice(start, start + 500) });
        // Another device's change in the same moment is read on the next sync.
        if (answer.changes.some((change) => !sent.has(change.item))) again = true;
        else seq = answer.latest;
      }
    }
    host.store(stateKey, { seq, known: Object.fromEntries([...settled].map(([key, record]) => [key, JSON.stringify(record)])) });
  }

  function run(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    const id = account;
    if (id === undefined || unavailable) return Promise.resolve();
    running = once(id).then(() => host.syncing(true), (error: { status?: number }) => {
      // A server without sync, or a sign-in that ended, stops syncing until the next sign-in.
      if (error?.status === 404) unavailable = true;
      if (error?.status) host.syncing(false);
    }).finally(() => {
      running = undefined;
      if (again) {
        again = false;
        void run();
      }
    });
    return running;
  }

  return {
    /** Starts syncing for a signed-in account, or stops when signed out. */
    signedIn(id: number | undefined) {
      if (id === account) return;
      account = id;
      unavailable = false;
      host.syncing(false);
      if (id !== undefined) void run();
    },
    /** Sends a change made on this device, after a moment, so quick edits go together. */
    edited() {
      if (account === undefined) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), 1500);
    },
    sync: run,
  };
}
