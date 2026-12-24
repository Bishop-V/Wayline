/** Which tiles of map data the editor has, and which are on their way. */
export function loadedTiles() {
  let loaded = new Set<string>();
  let loading = new Set<string>();
  return {
    wanted: (key: string) => !loaded.has(key) && !loading.has(key),
    get busy() { return loading.size > 0; },
    /** Downloads one tile. A download begun before reset() is dropped, whether it arrives or fails. */
    async load<T>(key: string, download: () => Promise<T>, take: (data: T) => void) {
      const done = loaded;
      const pending = loading;
      pending.add(key);
      try {
        const data = await download();
        if (done !== loaded) return;
        take(data);
        done.add(key);
      } catch (error) {
        if (done === loaded) throw error;
      } finally {
        pending.delete(key);
      }
    },
    /** Forgets every tile, so that each is downloaded again when next in view. */
    reset() {
      loaded = new Set();
      loading = new Set();
    },
  };
}
