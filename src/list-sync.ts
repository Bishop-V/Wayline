// Keeps saved lists in step across a person's signed-in devices, through their home server's private copy.
//
// The device encrypts every list and every saved place before it leaves it (AES-256-GCM, with the item's id bound
// in), and names each one with an id it derives from the key, so the server holds only ciphertext it can't place.
// By default the key comes from the home server, which keeps it so a new device gets the lists back after sign-in,
// and whoever runs the server could read the lists. With private sync on, only the person's devices hold the key:
// each passkey keeps a copy the server can't open, and a new device unlocks the key with one (see passkey-key.ts).
//
// Each list and each entry is one item. A sync reads what changed on the server since the last one, keeps any
// change this device made since then over the server's, and sends this device's changes back. The newest change
// to an item wins, so two devices that edited different places both keep their edits, and order survives because
// every item carries its position.

import type { SavedEntry, SavedList, SavedLists } from './saved-lists';
import { readSavedLists, savedPlaceKey } from './saved-lists';
import { base64url, fromBase64url, newPasskey, unlockKey, wrapKey, type WrappedKey } from './passkey-key';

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

/** The account's key, split into one for encrypting items and one for naming them. */
export async function syncCrypto(key: string) {
  const raw = await crypto.subtle.importKey('raw', fromBase64url(key) as BufferSource, 'HKDF', false, ['deriveKey']);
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
type SyncState = { seq: number; known: Record<string, string>; keyCheck?: string };
type Privacy = { private: boolean; passkeys: WrappedKey[] };
/** A private sync key this device has unlocked, with the passkey copies it was unlocked from. */
type HeldKey = { key: string; wrapped: string[] };

/**
 * How the lists sync for the signed-in account: through the server, which holds the key; privately, where only the
 * person's devices hold it; locked, when private sync is on but this device hasn't unlocked it; or off.
 */
export type SyncMode = 'server' | 'private' | 'locked' | 'off';

export type ListSyncHost = {
  /** This server's v1 API, as a base address. */
  api: URL;
  current(): SavedLists;
  replace(next: SavedLists): void;
  read(key: string): unknown;
  store(key: string, value: unknown): void;
  /** Says how the lists are kept in step with the account, for the Saved panel. */
  syncing(mode: SyncMode): void;
  fetch?: typeof fetch;
};

const isRecord = (value: unknown): value is { key: string; record: ListRecord } => Boolean(value && typeof value === 'object'
  && typeof (value as { key?: unknown }).key === 'string' && (value as { record?: { kind?: unknown } }).record
  && ['list', 'entry'].includes(String((value as { record: { kind?: unknown } }).record.kind)));

const stopped = (status: number) => Object.assign(new Error('unavailable'), { status });

/** Syncs the lists while an account is signed in on a server that keeps a copy. */
export function createListSync(host: ListSyncHost) {
  const request = host.fetch ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  let account: number | undefined;
  let tools: { key: string; crypto: Awaited<ReturnType<typeof syncCrypto>> } | undefined;
  let running: Promise<void> | undefined;
  let again = false;
  let timer: number | undefined;
  let unavailable = false;
  let mode: SyncMode = 'off';

  const heldKey = (id: number) => host.read('list-sync-key:' + id) as HeldKey | null;
  const holdKey = (id: number, held: HeldKey | null) => host.store('list-sync-key:' + id, held);
  const setMode = (next: SyncMode) => {
    mode = next;
    host.syncing(next);
  };

  async function send(path: string, method = 'GET', body?: unknown) {
    const response = await request(new URL(path, host.api), body === undefined && method === 'GET'
      ? { credentials: 'same-origin', cache: 'no-store' }
      : { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (response.status === 404 || response.status === 401) throw stopped(response.status);
    return response;
  }

  async function call<T>(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<T> {
    const response = await send(path, method, body);
    if (!response.ok) throw new Error('Sync failed with ' + response.status);
    return await response.json() as T;
  }

  /** The key the account's lists are encrypted with now, or a locked error when this device can't have it. */
  async function currentKey(id: number): Promise<{ key: string; mode: 'server' | 'private' }> {
    const response = await send('account/sync-key');
    if (response.ok) return { key: (await response.json() as { key: string }).key, mode: 'server' };
    if (response.status !== 409) throw new Error('Sync failed with ' + response.status);
    const privacy = await call<Privacy>('account/sync-privacy');
    const held = heldKey(id);
    // A key unlocked before still counts while one of its passkey copies is on the account; private sync turned off
    // and on again from another device makes all new copies, under a new key.
    if (held && privacy.passkeys.some((passkey) => held.wrapped.includes(passkey.wrapped))) {
      holdKey(id, { key: held.key, wrapped: privacy.passkeys.map((passkey) => passkey.wrapped) });
      return { key: held.key, mode: 'private' };
    }
    if (held) holdKey(id, null);
    throw stopped(409);
  }

  async function once(id: number) {
    const current = await currentKey(id);
    if (tools?.key !== current.key) tools = { key: current.key, crypto: await syncCrypto(current.key) };
    const { crypto: keys } = tools;
    const keyCheck = await keys.itemId('key check');
    const stateKey = 'list-sync:' + id;
    let saved = host.read(stateKey) as SyncState | null;
    // A new key starts over as a first sync: items under the old key no longer open, and their ids don't match.
    if (saved?.keyCheck && saved.keyCheck !== keyCheck) saved = null;
    const known = new Map(Object.entries(saved?.known ?? {}));
    let since = typeof saved?.seq === 'number' ? saved.seq : 0;
    // Item ids for every item this device knows, to place the server's removals.
    const names = new Map<string, string>();
    for (const key of new Set([...known.keys(), ...listRecords(host.current()).keys()])) names.set(await keys.itemId(key), key);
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
    // Turning private sync on or off empties the server's copy, which reads as every item being removed. When that
    // happened since this sync asked for the key, the removals say nothing about the lists, so this device keeps its own.
    if ([...remote.values()].includes(null) && (await currentKey(id)).key !== current.key) {
      again = true;
      return current.mode;
    }
    // Read only now, with nothing to wait for before the lists are put back, so an edit made meanwhile isn't lost.
    const local = listRecords(host.current());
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
    host.store(stateKey, {
      seq, keyCheck, known: Object.fromEntries([...settled].map(([key, record]) => [key, JSON.stringify(record)])),
    });
    return current.mode;
  }

  function run(): Promise<void> {
    if (running) {
      again = true;
      return running;
    }
    const id = account;
    if (id === undefined || unavailable) return Promise.resolve();
    running = once(id).then(setMode, (error: { status?: number }) => {
      // A server without sync, or a sign-in that ended, stops syncing until the next sign-in.
      if (error?.status === 404) unavailable = true;
      if (error?.status) setMode(error.status === 409 ? 'locked' : 'off');
    }).finally(() => {
      running = undefined;
      if (again) {
        again = false;
        void run();
      }
    });
    return running;
  }

  function signedInAccount() {
    if (account === undefined) throw new Error('Sign in to change how your lists sync.');
    return account;
  }

  /** Waits for a sync under way, so a key change doesn't land in the middle of one. */
  const settle = async () => { while (running) await running.catch(() => undefined); };

  return {
    /** Starts syncing for a signed-in account, or stops; `signedOut` forgets the private key this device held. */
    signedIn(id: number | undefined, signedOut = false) {
      if (id === account) return;
      if (signedOut && account !== undefined) holdKey(account, null);
      account = id;
      unavailable = false;
      tools = undefined;
      setMode('off');
      if (id !== undefined) void run();
    },
    /** Sends a change made on this device, after a moment, so quick edits go together. */
    edited() {
      if (account === undefined) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void run(), 1500);
    },
    sync: run,
    /** How the lists sync now, after checking with the server. */
    async mode() {
      await settle();
      await run();
      return mode;
    },
    /**
     * Turns private sync on: a new key, kept with a new passkey. The server forgets its key and its copy of the lists,
     * and this device sends them again under the new key.
     */
    async turnOnPrivate(name: string) {
      const id = signedInAccount();
      const key = base64url(crypto.getRandomValues(new Uint8Array(32)));
      const passkey = await newPasskey(name);
      const copy = await wrapKey(key, passkey.id, passkey.secret);
      await settle();
      // Held before the server forgets its key, so a closed page can't leave the lists with no key anywhere.
      holdKey(id, { key, wrapped: [copy.wrapped] });
      try {
        await call<Privacy>('account/sync-privacy', copy, 'PUT');
      } catch (error) {
        holdKey(id, null);
        throw error;
      }
      await run();
    },
    /** Unlocks private sync on this device with one of the account's passkeys. */
    async unlockPrivate() {
      const id = signedInAccount();
      const privacy = await call<Privacy>('account/sync-privacy');
      if (!privacy.private) return void await run();
      const key = await unlockKey(privacy.passkeys);
      holdKey(id, { key, wrapped: privacy.passkeys.map((passkey) => passkey.wrapped) });
      await run();
    },
    /** How many passkeys can unlock private sync, as this device last saw. */
    passkeyCount() {
      return account === undefined ? 0 : heldKey(account)?.wrapped.length ?? 0;
    },
    /**
     * Adds another passkey that can unlock private sync, such as one in another passkey manager, so losing one
     * passkey doesn't lose the lists. Needs this device to hold the key.
     */
    async addPasskey(name: string) {
      const id = signedInAccount();
      const held = heldKey(id);
      if (!held) throw new Error('Unlock private sync on this device first.');
      const passkey = await newPasskey(name);
      const copy = await wrapKey(held.key, passkey.id, passkey.secret);
      const privacy = await call<Privacy>('account/sync-privacy/passkeys', copy);
      holdKey(id, { key: held.key, wrapped: privacy.passkeys.map((each) => each.wrapped) });
    },
    /**
     * Turns private sync off: the server holds the key again. A device that has the key hands it back, so the lists
     * don't need sending again; one that doesn't gives a new key and sends what it has.
     */
    async turnOffPrivate() {
      const id = signedInAccount();
      await settle();
      const key = heldKey(id)?.key ?? base64url(crypto.getRandomValues(new Uint8Array(32)));
      await call<Privacy>('account/sync-privacy', { key }, 'DELETE');
      holdKey(id, null);
      await run();
    },
  };
}

export type ListSync = ReturnType<typeof createListSync>;
