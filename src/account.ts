// The Account dialog: sign in with OpenStreetMap or a username and password, link OpenStreetMap to an account,
// and turn an OpenStreetMap-only sign-in into a full Wayline account.
import './account.css';
import {
  addCredentials, changePassword, createAccount, currentAccount, deleteAccount, minimumPassword, setPicture,
  signInWithPassword, signOutOfAccount, unlinkOsm, type AccountPicture, type WaylineAccount,
} from './account-api';
import { drawAccountPicture, forgetOsmPicture, osmProfileUrl } from './account-picture';
import { accountName } from './account-picture-rules';
import osmLogo from './openstreetmap-logo.svg';
import { loginAvailable, onSessionChange, signedInUser, signIn as signInToOsm, signOut as signOutOfOsm, testServer } from './osm-api';
import { element, icon, message } from './ui';

type Field = { name: string; label: string; type?: 'text' | 'password'; autocomplete: AutoFill; hint?: string };

const username = (autocomplete: AutoFill = 'username'): Field => ({ name: 'username', label: 'Username', autocomplete });
const newPassword = (label = 'Password'): Field => ({
  name: 'password', label, type: 'password', autocomplete: 'new-password', hint: `At least ${minimumPassword} characters`,
});
const currentPassword = (label = 'Password'): Field => ({ name: 'current', label, type: 'password', autocomplete: 'current-password' });

function button(text: string, click: () => void, className = 'text-button') {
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
  // Wayline accounts sign in on the main OpenStreetMap server; ?osm=test keeps OpenStreetMap in the browser only.
  const osmAccounts = loginAvailable && !testServer;
  let account: WaylineAccount | null | undefined;
  let mode: 'sign-in' | 'create' = 'sign-in';

  const setStatus = (text = '') => { status.textContent = text; };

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
    return button(text, () => {
      signInToOsm(location.href, { link }).catch((error: unknown) => setStatus(message(error)));
      setStatus('Finish signing in in the OpenStreetMap window.');
    }, className);
  }

  /** Signs out of OpenStreetMap too when the browser's OpenStreetMap sign-in belongs to this account. */
  async function forgetOsm(previous: WaylineAccount | null | undefined) {
    forgetOsmPicture();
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
        ? 'Wayline can’t reset a forgotten password. Link your OpenStreetMap account afterwards so you always have a way back in.'
        : 'Wayline can’t reset a forgotten password, so keep it somewhere safe.'));
      const line = element('p', '', 'Already have an account? ');
      line.append(button('Sign in', () => { mode = 'sign-in'; setStatus(''); render(); }));
      parts.push(line);
    }
    return parts;
  }

  function deleteSection(current: WaylineAccount) {
    const details = element('details', 'account-section');
    details.append(element('summary', '', 'Delete account'),
      element('p', '', 'This removes your Wayline account from this server. Your OpenStreetMap account and edits stay as they are.'));
    if (current.hasPassword) {
      details.append(form([currentPassword('Your password')], 'Delete account', ({ current: password }) => deleteAccount(password),
        () => { void forgetOsm(current); }));
    } else {
      details.append(button('Delete account', () => {
        setStatus('');
        deleteAccount().then(async () => {
          await forgetOsm(current);
          account = null;
          render();
        }, (error: unknown) => setStatus(message(error)));
      }, 'primary-button'));
    }
    return details;
  }

  function signOutButton(current: WaylineAccount) {
    return button('Sign out', () => {
      setStatus('');
      signOutOfAccount().then(async () => {
        await forgetOsm(current);
        account = null;
        mode = 'sign-in';
        render();
      }, (error: unknown) => setStatus(message(error)));
    }, 'text-button account-sign-out');
  }

  /** Who is signed in, with the account's picture. */
  function who(current: WaylineAccount, text: string) {
    const head = element('div', 'account-who');
    const picture = element('span', 'account-picture-large');
    drawAccountPicture(picture, current);
    head.append(picture, element('p', '', text));
    return head;
  }

  /** The linked OpenStreetMap account: the logo and name link to its profile on openstreetmap.org. */
  function osmProfile(name: string) {
    const link = element('a', 'account-osm-profile');
    link.href = osmProfileUrl(name);
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    const logo = element('img', 'account-osm-logo');
    logo.src = osmLogo;
    logo.alt = '';
    logo.width = 32;
    logo.height = 32;
    const text = element('span', 'account-osm-name', name);
    link.append(logo, text, element('span', 'sr-only', ' (opens your OpenStreetMap profile)'));
    link.title = 'Open your OpenStreetMap profile';
    return link;
  }

  /** The picture choice, on servers that keep it: the older Node accounts service sends no `picture`. */
  function pictureSection(current: WaylineAccount): HTMLElement[] {
    if (current.picture === undefined) return [];
    const section = element('fieldset', 'account-section account-picture-choice');
    section.append(element('legend', '', 'Picture'));
    const choices: [AccountPicture, string][] = [['letter', 'First letter of your name'], ['osm', 'Your OpenStreetMap picture']];
    const chosen = current.osm && current.picture === 'osm' ? 'osm' : 'letter';
    for (const [value, label] of choices) {
      const row = element('label', 'account-choice');
      const input = element('input');
      input.type = 'radio';
      input.name = 'account-picture';
      input.value = value;
      input.checked = value === chosen;
      input.disabled = value === 'osm' && !current.osm;
      input.addEventListener('change', () => {
        if (!input.checked) return;
        section.inert = true;
        setStatus('');
        // Picking the OpenStreetMap picture again looks it up again, in case it just changed there.
        forgetOsmPicture();
        setPicture(value).then((result) => {
          account = result;
          render();
        }, (error: unknown) => {
          section.inert = false;
          setStatus(message(error));
          render();
        });
      });
      row.append(input, document.createTextNode(` ${label}`));
      section.append(row);
    }
    section.append(element('p', 'account-note', current.osm
      ? 'Only you see your picture. Wayline keeps just this choice. Your OpenStreetMap picture loads from OpenStreetMap, and changes when you change it there.'
      : 'Only you see your picture. Link OpenStreetMap to use the picture from your profile there.'));
    return [section];
  }

  function osmOnly(current: WaylineAccount) {
    const port = element('section', 'account-section');
    port.append(
      element('h3', '', 'Make it a Wayline account'),
      element('p', '', 'Add a username and password so you can also sign in without OpenStreetMap. It stays the same account, and OpenStreetMap stays linked.'),
      form([username('username'), newPassword()], 'Add username and password',
        ({ username: name, password }) => addCredentials(name, password),
        () => setStatus('Your account now has a username and password.')),
    );
    const osm = element('section', 'account-section');
    osm.append(element('h3', '', 'OpenStreetMap'));
    if (current.osm) osm.append(osmProfile(current.osm.name), element('p', '', 'You sign in with it and edit places.'));
    return [
      who(current, `Signed in with OpenStreetMap as ${current.osm?.name ?? 'your OpenStreetMap account'}.`),
      osm, ...pictureSection(current), port, signOutButton(current), deleteSection(current),
    ];
  }

  function full(current: WaylineAccount) {
    const osm = element('section', 'account-section');
    osm.append(element('h3', '', 'OpenStreetMap'));
    if (current.osm) {
      osm.append(osmProfile(current.osm.name));
      const line = element('p', '', 'You can sign in with it and edit places. ');
      line.append(button('Unlink', () => {
        setStatus('');
        unlinkOsm().then(async (result) => {
          await forgetOsm(current);
          account = result;
          render();
        }, (error: unknown) => setStatus(message(error)));
      }));
      osm.append(line);
    } else if (osmAccounts) {
      osm.append(element('p', '', 'Link your OpenStreetMap account to sign in with it and to edit places.'), osmButton('Link OpenStreetMap', true));
    } else {
      osm.append(element('p', '', 'Linking OpenStreetMap isn’t available on this server.'));
    }
    const password = element('details', 'account-section');
    password.append(element('summary', '', 'Change password'),
      form([currentPassword('Current password'), newPassword('New password')], 'Change password',
        ({ current: old, password: next }) => changePassword(old, next),
        () => setStatus('Your password is changed, and other devices are signed out.')));
    return [
      who(current, `Signed in as ${current.username}.`),
      osm, ...pictureSection(current), password, signOutButton(current), deleteSection(current),
    ];
  }

  function renderButton() {
    topButton.hidden = account === undefined;
    topButton.classList.toggle('signed-in', Boolean(account));
    const drawn = account ? `${account.id} ${account.picture ?? ''} ${account.osm?.id ?? ''} ${accountName(account)}` : String(account);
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
    else if (!account.username) body.replaceChildren(...osmOnly(account));
    else body.replaceChildren(...full(account));
  }

  async function refresh() {
    try {
      account = await currentAccount();
    } catch (error) {
      setStatus(message(error));
      return;
    }
    render();
  }

  onSessionChange((note) => {
    if (note.type === 'failed') setStatus(note.error ?? 'Sign-in did not finish.');
    else if (note.type === 'signed-in') {
      setStatus(note.error ? `OpenStreetMap wasn’t linked: ${note.error}` : '');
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
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    dialog.close();
  });
  void refresh();

  return function openAccount() {
    render();
    if (app) app.inert = true;
    dialog.show();
    void refresh();
  };
}
