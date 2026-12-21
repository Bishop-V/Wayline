// Account pictures: the account's first letter, or the picture on its linked OpenStreetMap profile.
// Wayline's server keeps only which of the two the person chose. The letter is drawn here; the OpenStreetMap
// picture is looked up on OpenStreetMap's public profile and loaded from there, only when the person chose it.
import type { WaylineAccount } from './account-api';
import { accountName, firstLetter, letterColour, pictureAddress } from './account-picture-rules';
import { accountOsmApi, accountOsmWebsite } from './osm-api';
import { element } from './ui';

const cacheKey = 'wayline-osm-picture';
const cacheMs = 24 * 60 * 60 * 1000;
/** A profile with no picture is asked again sooner, so a newly added one shows within the hour. */
const noPictureMs = 60 * 60 * 1000;
type Cached = { id: number; url: string | null; at: number };

/** The account's OpenStreetMap profile page. */
export function osmProfileUrl(name: string) {
  return `${accountOsmWebsite}/user/${encodeURIComponent(name)}`;
}

/** Kept in memory too, so the page asks OpenStreetMap once even where storage is off. */
let remembered: Cached | undefined;

function fresh(cached: Cached | null | undefined, id: number) {
  return cached?.id === id && Date.now() - cached.at < (cached.url ? cacheMs : noPictureMs) ? cached : undefined;
}

function readCache(id: number): Cached | undefined {
  if (fresh(remembered, id)) return remembered;
  try {
    return fresh(JSON.parse(localStorage.getItem(cacheKey) ?? 'null') as Cached | null, id);
  } catch { /* Storage may be off. */ }
  return undefined;
}

function writeCache(value: Cached) {
  remembered = value;
  try { localStorage.setItem(cacheKey, JSON.stringify(value)); } catch { /* Storage may be off. */ }
}

/** Forgets the looked-up picture, for when the person signs out, picks it again or stops using it. */
export function forgetOsmPicture() {
  remembered = undefined;
  try { localStorage.removeItem(cacheKey); } catch { /* Storage may be off. */ }
}

const lookups = new Map<number, Promise<string | null>>();

/** The picture on an OpenStreetMap profile, from OpenStreetMap's public profile, looked up at most once a day. */
export function osmPicture(id: number): Promise<string | null> {
  const cached = readCache(id);
  if (cached) return Promise.resolve(cached.url);
  let lookup = lookups.get(id);
  if (!lookup) {
    lookup = fetch(`${accountOsmApi}/api/0.6/user/${id}.json`, { credentials: 'omit', referrerPolicy: 'no-referrer' })
      .then(async (response) => {
        if (!response.ok) return null;
        const data = await response.json() as { user?: { img?: { href?: unknown } } };
        const url = pictureAddress(data.user?.img?.href);
        writeCache({ id, url, at: Date.now() });
        return url;
      })
      .catch(() => null)
      .finally(() => lookups.delete(id));
    lookups.set(id, lookup);
  }
  return lookup;
}

/**
 * Draws the account's picture into `node`: the letter first, then the OpenStreetMap picture once it loads, if the
 * person chose it. A picture that fails to load leaves the letter.
 */
export function drawAccountPicture(node: HTMLElement, account: WaylineAccount) {
  node.classList.add('account-picture');
  node.style.setProperty('--letter-colour', letterColour(account.id));
  const letter = element('span', 'account-letter', firstLetter(accountName(account)));
  letter.setAttribute('aria-hidden', 'true');
  node.replaceChildren(letter);
  const osm = account.osm;
  if (account.picture !== 'osm' || !osm) return;
  void osmPicture(osm.id).then((url) => {
    if (!url || !node.contains(letter)) return;
    const image = element('img');
    image.alt = '';
    image.referrerPolicy = 'no-referrer';
    image.decoding = 'async';
    image.addEventListener('load', () => { if (node.contains(letter)) node.replaceChildren(image); }, { once: true });
    image.src = url;
  });
}
