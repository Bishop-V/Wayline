// This browser's own uploads to Wikimedia Commons, by place. Apart from the upload code (commons-upload.ts), so a
// first visit doesn't download that.
const uploadsKey = 'wayline:commons-uploads';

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
