// Asks the saved areas what the server would have answered, when the server can't be reached.
import type { Question } from './offline-answers';
import type { AreaFile, FromWorker, ToWorker } from './offline-places.worker';
import { installedPacks, onPacksChange, packFile } from './offline-store';

let worker: Promise<Worker | undefined> | undefined;
let asked = 0;
const waiting = new Map<number, (answer: unknown) => void>();

function stop() {
  void worker?.then((running) => running?.terminate());
  worker = undefined;
  for (const done of waiting.values()) done(undefined);
  waiting.clear();
}
// The next question opens the areas that are here then.
onPacksChange(stop);

async function start() {
  const areas = (await Promise.all((await installedPacks()).map(async (pack): Promise<AreaFile | undefined> => {
    const places = await packFile(pack, 'places');
    return places && { id: pack.id, version: pack.version, bounds: pack.bounds, places };
  }))).filter((area) => area !== undefined);
  if (!areas.length) return;
  const running = new Worker(new URL('./offline-places.worker.ts', import.meta.url), { type: 'module' });
  running.addEventListener('message', ({ data }: MessageEvent<FromWorker>) => {
    waiting.get(data.ask)?.(data.answer);
    waiting.delete(data.ask);
  });
  running.addEventListener('error', stop);
  running.postMessage({ areas } satisfies ToWorker);
  return running;
}

/** What the saved areas know, or nothing when none of them can tell. */
export async function savedAnswer(question: Question, signal?: AbortSignal): Promise<unknown> {
  worker ??= start();
  const running = await worker.catch(() => undefined);
  if (!running || signal?.aborted) return;
  const ask = ++asked;
  return new Promise((resolve) => {
    waiting.set(ask, resolve);
    signal?.addEventListener('abort', () => { waiting.delete(ask); resolve(undefined); }, { once: true });
    running.postMessage({ ask, question } satisfies ToWorker);
  });
}
