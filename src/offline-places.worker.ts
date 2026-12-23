// Reads the saved areas' place databases away from the page, since SQLite waits for the disk.
import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { answer } from './offline-answers';
import type { Question, SavedArea } from './offline-answers';
import { openDatabase } from './offline-db';

export type AreaFile = { id: string; version: string; bounds: readonly number[]; places: Blob };
/** Which areas there are, or a question about them with the number its answer goes back under. */
export type ToWorker = { areas: AreaFile[] } | { ask: number; question: Question };
export type FromWorker = { ask: number; answer?: unknown };

/** Only workers have it, so the types for pages leave it out. */
declare class FileReaderSync {
  readAsArrayBuffer(part: Blob): ArrayBuffer;
}

const sqlite = sqlite3InitModule();
let areas: Promise<{ close: () => void; area: SavedArea }[]> = Promise.resolve([]);

async function open(files: AreaFile[]) {
  const sqlite3 = await sqlite;
  const reader = new FileReaderSync();
  return files.map(({ id, version, bounds, places }) => {
    const { rows, close } = openDatabase(sqlite3, id + '-' + version, places.size,
      (offset, length) => new Uint8Array(reader.readAsArrayBuffer(places.slice(offset, offset + length))));
    return { close, area: { bounds, rows } };
  });
}

// One at a time and in order, so a question asked after a change is answered from the new areas.
let queue: Promise<unknown> = Promise.resolve();
self.addEventListener('message', ({ data }: MessageEvent<ToWorker>) => {
  queue = queue.then(async () => {
    if ('areas' in data) {
      for (const { close } of await areas.catch(() => [])) close();
      areas = open(data.areas);
      await areas.catch(() => {});
      return;
    }
    const reply: FromWorker = { ask: data.ask };
    try {
      reply.answer = answer((await areas).map(({ area }) => area), data.question);
    } catch (error) {
      console.warn('A saved area could not be read.', error);
    }
    self.postMessage(reply);
  });
});
