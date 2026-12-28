import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

let server: ViteDevServer;
let sync: typeof import('../src/list-sync.ts');
let lists: typeof import('../src/saved-lists.ts');

before(async () => {
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true },
  });
  sync = await server.ssrLoadModule('/src/list-sync.ts') as typeof sync;
  lists = await server.ssrLoadModule('/src/saved-lists.ts') as typeof lists;
});
after(() => server?.close());

type Place = import('../src/places.ts').Place;
type SavedLists = import('../src/saved-lists.ts').SavedLists;
const place = (n: number) => ({ id: `osm:node:${n}`, osm: `node/${n}`, name: `Place ${n}`, kind: 'cafe', point: [n / 10, n / 10] }) as Place;
const start = () => lists.readSavedLists({ version: 1, lists: [] }, [], 1000);
const names = (state: SavedLists, id = 'favourites') => lists.listById(state, id)!.entries.map((entry) => entry.place.name);

test('lists turn into items and back unchanged', () => {
  let state = start();
  state = lists.togglePlace(state, 'favourites', place(1), 2000);
  state = lists.togglePlace(state, 'favourites', place(2), 3000);
  const made = lists.createList(state, 'Coffee', 'coffee');
  state = lists.togglePlace(made.state, made.list!.id, place(3), 4000);
  const records = sync.listRecords(state);
  assert.equal(records.size, state.lists.length + 3);
  assert.deepEqual(sync.listsFromRecords(records), state);
});

test('changes on two devices to different places both survive, and order holds', () => {
  const base = lists.togglePlace(start(), 'favourites', place(1), 2000);
  const known = new Map([...sync.listRecords(base)].map(([key, record]) => [key, JSON.stringify(record)]));
  // The other device added place 2; this one added place 3 and removed place 1.
  const other = sync.listRecords(lists.togglePlace(base, 'favourites', place(2), 3000));
  const remote = new Map([...other].filter(([key, record]) => known.get(key) !== JSON.stringify(record)));
  const mine = lists.togglePlace(lists.removePlace(base, 'favourites', place(1)), 'favourites', place(3), 4000);
  const { next, push } = sync.mergeRecords(sync.listRecords(mine), known, remote);
  assert.deepEqual(names(sync.listsFromRecords(next)), ['Place 2', 'Place 3']);
  // Only this device's own changes go back: place 1 removed, place 3 added.
  assert.deepEqual([...push.entries()].map(([key, record]) => [key.split(':').pop(), record === null]).sort(),
    [['node/1', true], ['node/3', false]]);
});

test('an unsent change on this device wins over the server’s change to the same item', () => {
  const base = start();
  const known = new Map([...sync.listRecords(base)].map(([key, record]) => [key, JSON.stringify(record)]));
  const theirs = sync.listRecords(lists.editList(base, 'favourites', { name: 'Theirs' })).get('list:favourites')!;
  const mine = lists.editList(base, 'favourites', { name: 'Mine' });
  const { next, push } = sync.mergeRecords(sync.listRecords(mine), known, new Map([['list:favourites', theirs]]));
  assert.equal(sync.listsFromRecords(next).lists[0].name, 'Mine');
  assert.equal((push.get('list:favourites') as { name: string }).name, 'Mine');
});

test('a list removed on another device takes its places with it', () => {
  const made = lists.createList(start(), 'Trip', 'plane');
  const base = lists.togglePlace(made.state, made.list!.id, place(5), 2000);
  const known = new Map([...sync.listRecords(base)].map(([key, record]) => [key, JSON.stringify(record)]));
  const id = made.list!.id;
  const { next, push } = sync.mergeRecords(sync.listRecords(base), known, new Map([[`list:${id}`, null], [`entry:${id}:node/5`, null]]));
  assert.equal(lists.listById(sync.listsFromRecords(next), id), undefined);
  assert.equal(push.size, 0);
});

test('items are encrypted, bound to their id, and named so the server can’t tell them apart', async () => {
  const key = Buffer.alloc(32, 7).toString('base64url');
  const keys = await sync.syncCrypto(key);
  const id = await keys.itemId('list:favourites');
  assert.match(id, /^[A-Za-z0-9_-]{32}$/);
  assert.equal(await keys.itemId('list:favourites'), id);
  assert.notEqual(await keys.itemId('list:trips'), id);
  const sealed = await keys.seal(id, { key: 'list:favourites', record: { name: 'Favourites' } });
  assert.ok(!sealed.includes('Favourites') && !Buffer.from(sealed, 'base64url').toString().includes('Favourites'));
  assert.deepEqual(await keys.open(id, sealed), { key: 'list:favourites', record: { name: 'Favourites' } });
  await assert.rejects(keys.open(await keys.itemId('list:trips'), sealed));
  const other = await sync.syncCrypto(Buffer.alloc(32, 8).toString('base64url'));
  await assert.rejects(other.open(id, sealed));
});

/** The server's sync endpoints, in memory: a change log per account with the newest change per item. */
function fakeServer() {
  let key = Buffer.alloc(32, 3).toString('base64url');
  let passkeys: { credential_id: string; wrapped: string }[] = [];
  const items = new Map<string, { seq: number; data: string | null }>();
  let seq = 0;
  const seen: string[] = [];
  let beforeChanges: (() => void) | undefined;
  const page = (since: number) => {
    const changes = [...items].map(([item, value]) => ({ item, ...value })).filter((change) => change.seq > since)
      .sort((a, b) => a.seq - b.seq);
    return { changes, latest: Math.max(since, seq), more: false };
  };
  const fetch = async (input: URL | RequestInfo, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/account/sync-key')) {
      return passkeys.length ? Response.json({ title: 'Private sync is on' }, { status: 409 }) : Response.json({ key, holder: 'server' });
    }
    if (url.pathname.endsWith('/account/sync-privacy')) {
      if (init.method === 'DELETE') {
        key = (JSON.parse(String(init.body)) as { key: string }).key;
        passkeys = [];
      }
      return Response.json({ private: passkeys.length > 0, passkeys });
    }
    const happens = beforeChanges;
    beforeChanges = undefined;
    happens?.();
    const since = Number(url.searchParams.get('since') ?? 0);
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { changes: { item: string; data: string | null }[] };
      for (const change of body.changes) {
        items.set(change.item, { seq: ++seq, data: change.data });
        if (change.data) seen.push(change.data);
      }
    }
    return Response.json(page(since));
  };
  /** What turning private sync on does on the server: the key is gone, and every item becomes a removal. */
  const goPrivate = (wrapped: string) => {
    key = '';
    passkeys = [{ credential_id: 'cred', wrapped }];
    for (const [item, value] of items) if (value.data !== null) items.set(item, { seq: ++seq, data: null });
  };
  /** Has something happen once, just before the server answers the next request for changes. */
  const onChanges = (happens: () => void) => { beforeChanges = happens; };
  return { fetch: fetch as typeof globalThis.fetch, seen, goPrivate, onChanges };
}

function device(server: ReturnType<typeof fakeServer>) {
  const storage = new Map<string, unknown>();
  let state = start();
  let mode = 'off';
  const runner = sync.createListSync({
    api: new URL('https://wayline.test/api/wayline/v1/'),
    current: () => state,
    replace: (next) => { state = next; },
    read: (key) => storage.get(key) ?? null,
    store: (key, value) => { storage.set(key, JSON.parse(JSON.stringify(value))); },
    syncing: (next) => { mode = next; },
    fetch: server.fetch,
  });
  runner.signedIn(1);
  return {
    runner,
    storage,
    get mode() { return mode; },
    get state() { return state; },
    set state(next) { state = next; },
    run: async () => { await runner.sync(); await runner.sync(); },
  };
}

test('two devices converge after editing offline, and the server sees only ciphertext', async () => {
  const shared = fakeServer();
  const laptop = device(shared);
  const phone = device(shared);
  await laptop.run();
  await phone.run();
  laptop.state = lists.togglePlace(laptop.state, 'favourites', place(1), 2000);
  await laptop.run();
  await phone.run();
  assert.deepEqual(names(phone.state), ['Place 1']);
  // Offline, the laptop adds place 2 and the phone adds place 3 and renames the list.
  laptop.state = lists.togglePlace(laptop.state, 'favourites', place(2), 3000);
  phone.state = lists.editList(lists.togglePlace(phone.state, 'favourites', place(3), 4000), 'favourites', { name: 'Best' });
  await laptop.run();
  await phone.run();
  await laptop.run();
  assert.deepEqual(laptop.state, phone.state);
  assert.deepEqual(names(laptop.state).sort(), ['Place 1', 'Place 2', 'Place 3']);
  assert.equal(laptop.state.lists[0].name, 'Best');
  for (const data of shared.seen) assert.ok(!Buffer.from(data, 'base64url').toString('latin1').includes('Place'));
});

test('a new device that signs in takes the account’s lists and adds what only it has', async () => {
  const shared = fakeServer();
  const laptop = device(shared);
  laptop.state = lists.editList(lists.togglePlace(laptop.state, 'favourites', place(1), 2000), 'favourites', { name: 'Best' });
  await laptop.run();
  const phone = device(shared);
  // The phone saved a place before signing in.
  phone.state = lists.togglePlace(start(), 'want-to-go', place(9), 2500);
  await phone.run();
  await laptop.run();
  assert.equal(phone.state.lists[0].name, 'Best');
  assert.deepEqual(names(phone.state), ['Place 1']);
  assert.deepEqual(names(laptop.state, 'want-to-go'), ['Place 9']);
  assert.deepEqual(laptop.state, phone.state);
});

test('an edit made while a sync waits for the server is kept', async () => {
  const shared = fakeServer();
  const laptop = device(shared);
  await laptop.run();
  laptop.state = lists.togglePlace(laptop.state, 'favourites', place(1), 2000);
  await laptop.run();
  const phone = device(shared);
  // The phone saves a place just as the server's answer, which holds place 1, arrives.
  shared.onChanges(() => { phone.state = lists.togglePlace(phone.state, 'favourites', place(2), 3000); });
  await phone.run();
  assert.deepEqual(names(phone.state).sort(), ['Place 1', 'Place 2']);
});

test('a sync under way when another device turns private sync on keeps the lists', async () => {
  const shared = fakeServer();
  const phone = device(shared);
  phone.state = lists.togglePlace(phone.state, 'favourites', place(1), 2000);
  await phone.run();
  await phone.runner.mode();
  // The server drops its copy between this sync asking for the key and reading the changes.
  shared.onChanges(() => shared.goPrivate('copy-1'));
  await phone.run();
  assert.equal(phone.mode, 'locked');
  assert.deepEqual(names(phone.state), ['Place 1']);
});

test('private sync: the lists survive the switch, a device without the key waits, and turning it off keeps them', async () => {
  const shared = fakeServer();
  const laptop = device(shared);
  const phone = device(shared);
  laptop.state = lists.togglePlace(laptop.state, 'favourites', place(1), 2000);
  await laptop.run();
  await phone.run();
  assert.equal(laptop.mode, 'server');
  // The laptop turns private sync on: it holds a new key, and the server forgets its key and its copy.
  const privateKey = Buffer.alloc(32, 9).toString('base64url');
  laptop.storage.set('list-sync-key:1', { key: privateKey, wrapped: ['copy-1'] });
  shared.goPrivate('copy-1');
  await laptop.run();
  assert.equal(laptop.mode, 'private');
  assert.deepEqual(names(laptop.state), ['Place 1']);
  // The phone can't read the lists until it unlocks the key, and keeps its own in the meantime.
  await phone.run();
  assert.equal(phone.mode, 'locked');
  assert.deepEqual(names(phone.state), ['Place 1']);
  laptop.state = lists.togglePlace(laptop.state, 'favourites', place(2), 3000);
  await laptop.run();
  phone.storage.set('list-sync-key:1', { key: privateKey, wrapped: ['copy-1'] });
  await phone.run();
  assert.equal(phone.mode, 'private');
  assert.deepEqual(phone.state, laptop.state);
  // Turning it off hands the same key back, so nothing needs sending again and the devices stay in step.
  await laptop.runner.turnOffPrivate();
  assert.equal(laptop.mode, 'server');
  assert.equal(laptop.storage.get('list-sync-key:1'), null);
  phone.state = lists.togglePlace(phone.state, 'favourites', place(3), 4000);
  await phone.run();
  await laptop.run();
  assert.equal(phone.mode, 'server');
  assert.deepEqual(names(laptop.state).sort(), ['Place 1', 'Place 2', 'Place 3']);
  assert.deepEqual(phone.state, laptop.state);
  for (const data of shared.seen) assert.ok(!Buffer.from(data, 'base64url').toString('latin1').includes('Place'));
});

test('a key unlocked before stops counting once private sync was turned on again with a new key', async () => {
  const shared = fakeServer();
  const phone = device(shared);
  phone.storage.set('list-sync-key:1', { key: Buffer.alloc(32, 9).toString('base64url'), wrapped: ['old-copy'] });
  shared.goPrivate('new-copy');
  await phone.run();
  assert.equal(phone.mode, 'locked');
  assert.equal(phone.storage.get('list-sync-key:1'), null);
});

test('a passkey’s copy of the key opens only with that passkey’s secret', async () => {
  const passkey = await server.ssrLoadModule('/src/passkey-key.ts') as typeof import('../src/passkey-key.ts');
  const key = Buffer.alloc(32, 5).toString('base64url');
  const id = new Uint8Array([1, 2, 3, 4]);
  const secret = new Uint8Array(32).fill(6);
  const copy = await passkey.wrapKey(key, id, secret);
  assert.equal(copy.credential_id, 'AQIDBA');
  assert.ok(!copy.wrapped.includes(key));
  assert.equal(await passkey.unwrapKey(copy, secret), key);
  await assert.rejects(passkey.unwrapKey(copy, new Uint8Array(32).fill(7)));
  await assert.rejects(passkey.unwrapKey({ ...copy, credential_id: 'AQIDBQ' }, secret));
});
