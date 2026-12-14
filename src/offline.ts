import region from '../config/region.json';

type Pack = { key: string; size: number };
type Reply = { pack?: Pack; progress?: number; total?: number; error?: string };
type Command = 'status' | 'download' | 'remove';

export function setupOffline() {
  const panel = document.querySelector<HTMLElement>('#offline-area')!;
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !('caches' in window)) return;
  const save = panel.querySelector<HTMLButtonElement>('#offline-download')!;
  const remove = panel.querySelector<HTMLButtonElement>('#offline-remove')!;
  const status = panel.querySelector<HTMLElement>('#offline-status')!;
  const base = new URL(import.meta.env.BASE_URL, document.baseURI);

  function show(pack?: Pack) {
    status.textContent = pack ? region.name + ' is available offline in this browser.'
      : 'Download the basemap, light rail lines, and named places. Directions require the local server.';
    save.textContent = pack ? 'Update download' : 'Download ' + region.name;
    remove.hidden = !pack;
  }

  async function send(command: Command, install = false) {
    let registration = await navigator.serviceWorker.getRegistration(base);
    if (!registration && !install) return;
    registration ??= await navigator.serviceWorker.register(new URL('offline-worker.js', base), { scope: base.pathname });
    const worker = registration.active ?? (await navigator.serviceWorker.ready).active;
    if (!worker) throw new Error('Offline storage is unavailable.');
    return new Promise<Pack | undefined>((resolve, reject) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = (event: MessageEvent<Reply>) => {
        const { progress, total, error, pack } = event.data;
        if (progress) { status.textContent = 'Downloading ' + region.name + '… ' + progress + ' of ' + total; return; }
        channel.port1.close();
        if (error) reject(new Error(error));
        else resolve(pack);
      };
      worker.postMessage({ action: command }, [channel.port2]);
    });
  }

  async function change(command: 'download' | 'remove') {
    save.disabled = remove.disabled = true;
    status.textContent = command === 'download' ? 'Starting download…' : 'Removing offline map…';
    try {
      const pack = await send(command, command === 'download');
      show(pack);
      if (pack) void navigator.storage.persist?.().catch(() => {});
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Offline storage is unavailable.';
    } finally {
      save.disabled = remove.disabled = false;
    }
  }

  save.addEventListener('click', () => { void change('download'); });
  remove.addEventListener('click', () => { void change('remove'); });
  panel.hidden = false;
  show();
  void send('status').then(show).catch(() => {});
}
