// Every part of the app that loads on demand (`import()`) and doesn't arrive is reported by Vite, in a built app, as
// `vite:preloadError`. What to do about it is in stale-build.ts, which is fetched once the app has started, so it's on
// hand when the files of this build are gone or there is no connection.
let loading: Promise<typeof import('./stale-build') | undefined> | undefined;
const load = () => loading ??= import('./stale-build').catch(() => {
  // Asked for again at the next failure, not at its own, which would go round without end.
  setTimeout(() => { loading = undefined; }, 1000);
  return undefined;
});

window.addEventListener('vite:preloadError', (event) => {
  const { payload } = event as Event & { payload?: Error };
  void load().then((part) => part?.partFailed(payload));
});
setTimeout(load, 1000);
