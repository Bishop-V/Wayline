// What happens when a part of the app doesn't arrive (load-failures.ts). A page from before the site was updated asks
// for files that are gone: it reloads itself once, or offers to when that would lose something. Without a connection
// nothing happens here, and whoever asked for the part says so.
import { cameraParam } from './address';
import { savedView } from './start-view';

/** The builds this tab has reloaded away from, so it can't go round in circles. */
const reloadedKey = 'wayline:reloaded';
/** On screen while there is work a reload would lose: guidance, the map editor, or a form for changing or writing something. */
const work = '.navigating, .editor, .place-picker, .contribute-form, .detail-review-form, .saved-list-editor, .commons-form';
const textFields = 'textarea, input:not([type=search], [type=checkbox], [type=radio], [type=file], [type=range], [type=hidden], [readonly])';
const failedStyles = new Set<string>();
let checking = false;

/** Whether someone is in the middle of something. The route's own boxes come back from the address. */
function busy() {
  return Boolean(document.activeElement?.matches('input, textarea, [contenteditable]'))
    || [...document.querySelectorAll(work)].some((part) => !part.closest('dialog:not([open]), [hidden]'))
    || [...document.querySelectorAll<HTMLInputElement>(textFields)]
      .some((field) => !field.closest('#route-form') && field.value !== field.defaultValue);
}

function reload() {
  // The address keeps what's open. Some addresses, such as the account settings', don't say where the map is.
  const view = savedView();
  if (view && location.hash && !/[#&]map=/.test(location.hash)) {
    history.replaceState(history.state, '', location.href + '&map=' + cameraParam(view));
  }
  location.reload();
}

function offerReload() {
  if (document.querySelector('[data-stale]')) return;
  // The toast's look, in front of everything, including a dialog that shuts the rest of the page out.
  const line = document.createElement('div');
  line.className = 'clipboard-toast';
  line.dataset.visible = line.dataset.stale = '';
  line.setAttribute('role', 'status');
  line.style.zIndex = '2147483647';
  const text = document.createElement('p');
  text.textContent = 'Wayline has been updated.';
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = 'Reload';
  button.addEventListener('click', reload);
  line.append(text, button);
  (document.querySelector('dialog:modal') ?? document.body).append(line);
}

async function check() {
  const script = document.querySelector('script[type=module][src]')?.getAttribute('src');
  if (!script) return;
  // Past the browser's cache, which also leaves the newest page in it for the reload.
  const response = await fetch(location.pathname + location.search, { cache: 'reload' });
  if (!response.ok || (await response.text()).includes(script)) return;
  let reloaded: string | null;
  try {
    reloaded = sessionStorage.getItem(reloadedKey);
    if (!busy() && !reloaded?.includes(script)) {
      sessionStorage.setItem(reloadedKey, (reloaded ?? '') + ' ' + script);
      reload();
      return;
    }
  } catch { /* Without storage a loop couldn't be noticed, so the person decides. */ }
  offerReload();
}

/** Asks again for stylesheets that didn't arrive, which Vite would otherwise leave out of the next try. */
function restoreStyles() {
  // A copy, emptied first: a link can fail and be noted again while this is still running.
  const styles = [...failedStyles];
  failedStyles.clear();
  for (const href of styles) {
    document.querySelector(`link[href="${href}"]`)?.remove();
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.onerror = () => failedStyles.add(href);
    document.head.append(link);
  }
}

window.addEventListener('wayline:retry', restoreStyles);

export function partFailed(error?: Error) {
  const style = /preload CSS for (\S+)/.exec(String(error?.message))?.[1];
  if (style) failedStyles.add(style);
  if (checking) return;
  checking = true;
  // No answer means no connection: the caller's own message stands.
  void check().catch(() => {}).finally(() => { checking = false; });
}
