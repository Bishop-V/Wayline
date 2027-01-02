// The Account dialog. Signed out, it holds the sign-in and create-account forms. Signed in, it opens as a small menu
// under the account button (picture, name, Account settings, Sign out). Account settings turns it into a page that
// fills the window, with an address of its own for each section (account-settings.ts, loaded when it's first opened).
import './account.css';
import {
  createAccount, currentAccount, minimumPassword, signInWithPassword, signOutOfAccount, type WaylineAccount,
} from './account-api';
import { accountAddress, parseAccountAddress, type AccountSection } from './address';
import { drawAccountPicture } from './account-picture';
import { accountName } from './account-picture-rules';
import { osmButtonLogo } from './osm-logo';
import {
  loginAvailable, onSessionChange, signedInUser, signIn as signInToOsm, signOut as signOutOfOsm, testServer,
} from './osm-api';
import { element, icon, message } from './ui';
import type { ListSync } from './list-sync';

export type Field = { name: string; label: string; type?: 'text' | 'password'; autocomplete: AutoFill; hint?: string };

export const username = (autocomplete: AutoFill = 'username'): Field => ({ name: 'username', label: 'Username', autocomplete });
export const newPassword = (label = 'Password'): Field => ({
  name: 'password', label, type: 'password', autocomplete: 'new-password', hint: `At least ${minimumPassword} characters`,
});
export const currentPassword = (label = 'Password'): Field => ({ name: 'current', label, type: 'password', autocomplete: 'current-password' });

type AccountListener = (account: WaylineAccount | null | undefined) => void;
const accountListeners = new Set<AccountListener>();
let shownAccount: WaylineAccount | null | undefined;

/** Calls `listener` with the signed-in account now and whenever it changes: null when signed out, undefined without accounts. */
export function onAccountChange(listener: AccountListener) {
  accountListeners.add(listener);
  listener(shownAccount);
}

let listSyncSettings: (() => Promise<ListSync>) | undefined;

/** Lets account settings show and change how saved lists sync; the sync code loads only when it's needed. */
export function setListSyncSettings(load: () => Promise<ListSync>) {
  listSyncSettings = load;
}

export function button(text: string, click: () => void, className = 'text-button') {
  const node = element('button', className, text);
  node.type = 'button';
  node.addEventListener('click', click);
  return node;
}

/**
 * Sets up the Account dialog and the account button at the top right of the map, which shows once this server
 * answers for accounts: Sign in when signed out, the account's picture when signed in.
 */
export function setupAccount(dialog: HTMLDialogElement, topButton: HTMLButtonElement) {
  const body = dialog.querySelector<HTMLElement>('.account-body')!;
  const status = dialog.querySelector<HTMLElement>('.account-status')!;
  const title = dialog.querySelector<HTMLElement>('#account-title')!;
  const back = dialog.querySelector<HTMLButtonElement>('.account-back')!;
  // Wayline accounts sign in on the main OpenStreetMap server; ?osm=test keeps OpenStreetMap in the browser only.
  const osmAccounts = loginAvailable && !testServer;
  let account: WaylineAccount | null | undefined;
  let mode: 'sign-in' | 'create' = 'sign-in';
  /** Signed in: the small menu, or the account settings. */
  let view: 'menu' | 'settings' = 'menu';
  /** The open section of the settings. Without one, a narrow screen lists them and a wide one shows the first. */
  let section: AccountSection | undefined;
  let settingsPage: typeof import('./account-settings').settingsPage | undefined;
  /** The settings' code didn't arrive, so there is a Try again button in their place. */
  let settingsFailed = false;

  const setStatus = (text = '') => {
    status.textContent = text;
    if (text) status.scrollIntoView({ block: 'nearest' });
  };

  function form(fields: Field[], submit: string, run: (values: Record<string, string>) => Promise<WaylineAccount | null>,
    after?: (result: WaylineAccount | null) => void) {
    const node = element('form', 'account-form');
    for (const field of fields) {
      const label = element('label', 'account-field', field.label);
      const input = element('input');
      input.name = field.name;
      input.type = field.type ?? 'text';
      input.autocomplete = field.autocomplete;
      input.required = true;
      if (field.name === 'username') {
        input.autocapitalize = 'none';
        input.spellcheck = false;
        input.maxLength = 32;
      }
      if (field.autocomplete === 'new-password') input.minLength = minimumPassword;
      label.append(input);
      if (field.hint) label.append(element('small', '', field.hint));
      node.append(label);
    }
    const send = element('button', 'primary-button', submit);
    send.type = 'submit';
    node.append(send);
    node.addEventListener('submit', (event) => {
      event.preventDefault();
      const values = Object.fromEntries([...new FormData(node)].map(([key, value]) => [key, String(value)]));
      node.inert = true;
      setStatus('');
      run(values).then((result) => {
        account = result;
        after?.(result);
        render();
      }, (error: unknown) => {
        node.inert = false;
        setStatus(message(error));
      });
    });
    return node;
  }

  function osmButton(text: string, link: boolean, className = 'primary-button') {
    const control = button(text, () => {
      signInToOsm(location.href, { link, account: true }).catch((error: unknown) => setStatus(message(error)));
      setStatus('Finish signing in in the OpenStreetMap window.');
    }, className);
    control.prepend(osmButtonLogo());
    return control;
  }

  /** Signs out of OpenStreetMap too when the browser's OpenStreetMap sign-in belongs to this account. */
  async function forgetOsm(previous: WaylineAccount | null | undefined) {
    if (previous?.osm && signedInUser()?.id === previous.osm.id) await signOutOfOsm();
  }

  function signedOut() {
    const parts: HTMLElement[] = [];
    if (mode === 'sign-in') {
      parts.push(element('p', '', osmAccounts ? 'Sign in with OpenStreetMap, or with a Wayline username and password.'
        : 'Sign in with your Wayline username and password.'));
      if (osmAccounts) parts.push(osmButton('Sign in with OpenStreetMap', false), element('p', 'account-or', 'or'));
      parts.push(form([username(), currentPassword()], 'Sign in',
        ({ username: name, current }) => signInWithPassword(name, current)));
      const line = element('p', '', 'New to Wayline? ');
      line.append(button('Create an account', () => { mode = 'create'; setStatus(''); render(); }));
      parts.push(line);
    } else {
      parts.push(form([username('username'), newPassword()], 'Create account',
        ({ username: name, password }) => createAccount(name, password)));
      parts.push(element('p', 'account-note', osmAccounts
        ? 'Wayline can’t reset a forgotten password. Connect your OpenStreetMap account afterwards so you always have a way back in.'
        : 'Wayline can’t reset a forgotten password, so keep it somewhere safe.'));
      const line = element('p', '', 'Already have an account? ');
      line.append(button('Sign in', () => { mode = 'sign-in'; setStatus(''); render(); }));
      parts.push(line);
    }
    return parts;
  }

  function signOutButton(current: WaylineAccount) {
    return button('Sign out', () => {
      setStatus('');
      signOutOfAccount().then(async () => {
        await forgetOsm(current);
        account = null;
        mode = 'sign-in';
        dialog.close();
        render();
      }, (error: unknown) => setStatus(message(error)));
    }, 'account-menu-row');
  }

  /** Whether the settings and the list of their sections take turns on a narrow screen, instead of sitting side by side. */
  const narrow = () => window.matchMedia('(max-width: 600px)').matches;

  /** How many steps of the browser's history the settings have taken since the map; 0 when a link opened them. */
  const settingsDepth = () => Number(history.state?.accountDepth) || 0;

  /** Opens a section of the settings, or the list of them, as a new step in the browser's history. */
  function goToSettings(next?: AccountSection) {
    const here = parseAccountAddress(location.hash);
    if (!here || here.section !== next) {
      const depth = here ? settingsDepth() && settingsDepth() + 1 : 1;
      history.pushState({ accountDepth: depth }, '', location.pathname + location.search + accountAddress(next));
    }
    showSettings(next);
  }

  /** From a section back to the list of them. */
  function backToSections() {
    if (settingsDepth() > 1) {
      history.back();
      return;
    }
    history.replaceState(history.state, '', location.pathname + location.search + accountAddress());
    showSettings();
  }

  function showSettings(next?: AccountSection) {
    const opening = view !== 'settings' || !dialog.open;
    if (opening) settingsFailed = false;
    const previous = section;
    view = 'settings';
    section = next;
    setStatus('');
    if (!dialog.open) show();
    render();
    if (!account) return;
    // Keyboard focus follows to what just came into view: the section, or on the way back its row in the list.
    const heading = body.querySelector<HTMLElement>('.account-settings-section > h3');
    const row = body.querySelector<HTMLElement>(`.account-settings-nav [data-section="${(narrow() ? previous : next) ?? 'profile'}"]`);
    if (narrow() ? next : opening) heading?.focus();
    else row?.focus();
  }

  /** The settings page. Its code loads the first time it's opened. */
  function settings(current: WaylineAccount): HTMLElement[] {
    if (settingsFailed) {
      return [button('Try again', () => {
        settingsFailed = false;
        // Also asks again for a stylesheet that didn't arrive (stale-build.ts).
        window.dispatchEvent(new Event('wayline:retry'));
        setStatus('');
        render();
      })];
    }
    if (!settingsPage) {
      // Not `import().then(…)` in one: a build tucks that inside what loads the stylesheet, so a stylesheet that didn't
      // arrive would never reach the failure here, and "Loading…" would stay.
      const code = () => import('./account-settings');
      code().then((loaded) => {
        settingsPage = loaded.settingsPage;
        if (dialog.open && view === 'settings') showSettings(section);
      }, () => {
        settingsFailed = true;
        if (dialog.open && view === 'settings') render();
        setStatus('Account settings didn’t load. Check your connection and try again.');
      });
      return [element('p', 'muted', 'Loading…')];
    }
    return settingsPage({
      account: current, section, osmAccounts, listSync: listSyncSettings, go: goToSettings, setStatus, form, osmButton, forgetOsm,
      changed: (result) => {
        account = result;
        render();
        body.querySelector<HTMLElement>('.account-settings-section > h3')?.focus({ preventScroll: true });
      },
    });
  }

  /** The signed-in menu: picture, name, Account settings and Sign out, like a map app's account menu. */
  function menu(current: WaylineAccount) {
    const card = element('div', 'account-card');
    const pictureWrap = element('div', 'account-card-picture');
    const picture = element('span', 'account-picture-large');
    drawAccountPicture(picture, current);
    const edit = element('button', 'account-picture-edit');
    edit.type = 'button';
    edit.setAttribute('aria-label', 'Change picture');
    edit.dataset.tooltip = 'Change picture';
    edit.append(icon('pencil'));
    edit.addEventListener('click', () => goToSettings('profile'));
    pictureWrap.append(picture, edit);
    const names = element('div', 'account-card-names');
    names.append(element('p', 'account-card-name', accountName(current)));
    names.append(element('p', 'account-card-handle', current.username
      ? `@${current.username}` : 'Signed in with OpenStreetMap'));
    card.append(pictureWrap, names);
    const manage = button('Account settings', () => goToSettings(), 'account-manage');
    const signOut = signOutButton(current);
    signOut.prepend(icon('log-out'));
    const privacy = button('Privacy', () => {
      dialog.close();
      document.querySelector<HTMLElement>('[data-about]')?.click();
    }, 'text-button account-privacy');
    return [card, manage, signOut, privacy];
  }

  /** The menu sits under the account button, the settings fill the window, and signing in sits in the middle of it. */
  function placeDialog() {
    const where = account ? view : 'centre';
    dialog.dataset.view = where;
    back.hidden = !(account && view === 'settings');
    title.textContent = !account ? (mode === 'create' ? 'Create an account' : 'Sign in') : view === 'settings' ? 'Account settings' : 'Account';
    title.classList.toggle('sr-only', where === 'menu');
  }

  function renderButton() {
    if (account !== shownAccount) {
      shownAccount = account;
      for (const listener of accountListeners) listener(account);
    }
    topButton.hidden = account === undefined;
    topButton.classList.toggle('signed-in', Boolean(account));
    const drawn = account ? `${account.id} ${account.picture ?? ''} ${account.pictureVersion ?? ''} ${accountName(account)}` : String(account);
    if (topButton.dataset.drawn === drawn) return;
    topButton.dataset.drawn = drawn;
    if (account) {
      const name = accountName(account);
      topButton.setAttribute('aria-label', `Account: ${name}`);
      topButton.dataset.tooltip = name ? `Account: ${name}` : 'Account';
      const picture = element('span');
      drawAccountPicture(picture, account);
      topButton.replaceChildren(picture);
    } else {
      topButton.setAttribute('aria-label', 'Sign in');
      delete topButton.dataset.tooltip;
      topButton.replaceChildren(icon('circle-user'), element('span', 'account-button-text', 'Sign in'));
    }
  }

  function render() {
    renderButton();
    if (account === undefined) body.replaceChildren(element('p', 'muted', 'Loading your account…'));
    else if (account === null) body.replaceChildren(...signedOut());
    else body.replaceChildren(...(view === 'menu' ? menu(account) : settings(account)));
    placeDialog();
  }

  async function refresh() {
    const before = account;
    try {
      account = await currentAccount();
    } catch (error) {
      setStatus(message(error));
      return;
    }
    // Still signed out: the form is already drawn, and drawing it again would empty what's been typed into it.
    if (account === null && before === null) return;
    render();
  }

  onSessionChange((note) => {
    if (note.type === 'failed') setStatus(note.error ?? 'Sign-in did not finish.');
    else if (note.type === 'signed-in') {
      setStatus(note.note ?? (note.error ? `OpenStreetMap wasn’t linked: ${note.error}` : ''));
      void refresh();
    }
  });
  // The dialog opens with show(), not showModal(), and shuts the map out with `inert` itself. A modal dialog sits
  // in the browser's top layer, and password managers that draw their sign-in suggestions there (Bitwarden) take
  // a page that keeps a modal open over a password field, with several other dialogs on the page, for one that is
  // fighting them, and turn their suggestions off. Out of the top layer, their suggestions show above it as usual.
  const app = document.getElementById('app');
  dialog.addEventListener('close', () => {
    setStatus('');
    if (app) app.inert = false;
    // A press elsewhere that closed the menu may have put focus on what was pressed, which keeps it.
    if (document.activeElement === document.body || dialog.contains(document.activeElement)) {
      const back = opener instanceof HTMLElement && opener !== document.body && opener.getClientRects().length ? opener : topButton;
      back.focus({ preventScroll: true });
    }
    view = 'menu';
    section = undefined;
    // Closed from the page itself, so its steps leave the browser's history; Back has already left them.
    if (!parseAccountAddress(location.hash)) return;
    if (settingsDepth() > 0) history.go(-settingsDepth());
    else history.replaceState(null, '', location.pathname + location.search);
  });
  back.addEventListener('click', () => {
    if (section && account && narrow()) backToSections();
    else dialog.close();
  });
  // A press outside the menu closes it, as a menu does. The map is inert meanwhile, so the press lands on the page.
  document.addEventListener('pointerdown', (event) => {
    if (dialog.open && dialog.dataset.view === 'menu' && !dialog.contains(event.target as Node)
      && !topButton.contains(event.target as Node)) dialog.close();
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    dialog.close();
  });
  let asked = false;
  void refresh().then(() => {
    asked = true;
    followAddress();
  });

  let opener: Element | null = null;
  function show() {
    // Only a modal dialog gives keyboard focus back by itself.
    if (!dialog.open) opener = document.activeElement;
    if (app) app.inert = true;
    dialog.show();
  }

  /** Shows the settings when the address names them, and closes them when it no longer does, as after Back. */
  function followAddress() {
    const wanted = parseAccountAddress(location.hash);
    if (wanted) {
      if (account !== undefined) showSettings(wanted.section);
      // A server without accounts has no settings to show.
      else if (asked) history.replaceState(null, '', location.pathname + location.search);
    } else if (!wanted && dialog.open && view === 'settings') dialog.close();
  }

  function toggle() {
    if (dialog.open) {
      dialog.close();
      return;
    }
    view = 'menu';
    render();
    show();
    void refresh();
  }

  return { toggle, followAddress };
}
