import { completeSignIn } from './osm-api';

const status = document.querySelector<HTMLElement>('#osm-login-status')!;
const back = document.querySelector<HTMLAnchorElement>('#osm-login-back')!;
const url = new URL(location.href);
// Keep the one-time code out of the browser history.
history.replaceState(null, '', location.pathname);

function sameOrigin(value?: string) {
  try {
    const target = new URL(value ?? '', location.href);
    return target.origin === location.origin ? target.href : undefined;
  } catch { return; }
}

void completeSignIn(url).then((result) => {
  const returnTo = sameOrigin(result.returnTo);
  if (returnTo) back.href = returnTo;
  back.hidden = false;
  if (!result.ok) {
    status.textContent = result.error;
    return;
  }
  if (result.linkError) {
    status.textContent = `You're signed in to OpenStreetMap as ${result.user.name}, but it wasn't linked: ${result.linkError}`;
    return;
  }
  if (result.accountUnavailable) {
    status.textContent = `You're signed in to OpenStreetMap as ${result.user.name}, but OpenStreetMap sign-in for Wayline accounts isn't set up on this server.`;
    if (result.popup) window.close();
    return;
  }
  status.textContent = result.account
    ? `You're signed in to Wayline with OpenStreetMap as ${result.user.name}. You can close this window.`
    : `You're signed in to OpenStreetMap as ${result.user.name}. You can close this window.`;
  if (result.popup) {
    window.close();
    return;
  }
  if (returnTo) location.replace(returnTo);
});
