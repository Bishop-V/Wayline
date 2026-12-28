// Works out one street tile at a time, away from the page. See server/crates/wayline-streets-wasm.
import wasmUrl from './generated/streets.wasm?url';

export type ToWorker = { x: number; y: number; basemap: { x: number; y: number; data: ArrayBuffer }[]; markings?: string };
export type FromWorker = { tile?: ArrayBuffer; failure?: string };

type Streets = {
  memory: WebAssembly.Memory;
  begin(x: number, y: number): void;
  room(bytes: number): number;
  basemap(x: number, y: number): number;
  markings(): number;
  finish(): number;
  tile(): number;
};

const code = fetch(wasmUrl).then((response) => response.arrayBuffer()).then(WebAssembly.compile);

async function work({ x, y, basemap, markings }: ToWorker): Promise<ArrayBuffer> {
  // A new one for each tile, which leaves nothing behind in memory, whatever happened to the last.
  const streets = (await WebAssembly.instantiate(await code)).exports as Streets;
  const give = (bytes: Uint8Array) => {
    // Making room can grow the memory, which gives it another buffer.
    const at = streets.room(bytes.length);
    new Uint8Array(streets.memory.buffer, at, bytes.length).set(bytes);
  };
  streets.begin(x, y);
  for (const { data, ...at } of basemap) {
    give(new Uint8Array(data));
    if (!streets.basemap(at.x, at.y)) throw new Error('A basemap tile could not be read.');
  }
  // Without them, streets are as the basemap has them.
  if (markings) {
    give(new TextEncoder().encode(markings));
    streets.markings();
  }
  const length = streets.finish();
  return streets.memory.buffer.slice(streets.tile(), streets.tile() + length);
}

self.addEventListener('message', ({ data }: MessageEvent<ToWorker>) => {
  void work(data).then((tile) => ({ tile }), (error: unknown) => ({ failure: String(error) })).then((answer: FromWorker) => {
    self.postMessage(answer, { transfer: answer.tile ? [answer.tile] : [] });
  });
});
