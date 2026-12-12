// The Account dialog: sign in with OpenStreetMap or a username and password, link OpenStreetMap to an account,
// and turn an OpenStreetMap-only sign-in into a full Wayline account.
import './account.css';
import {
  addCredentials, changePassword, createAccount, currentAccount, deleteAccount, minimumPassword, signInWithPassword,
  signOutOfAccount, unlinkOsm, type WaylineAccount,
} from './account-api';
import { loginAvailable, onSessionChange, signedInUser, signIn as signInToOsm, signOut as signOutOfOsm, testServer } from './osm-api';
import { element, message } from './ui';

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

/** Sets up the Account dialog and shows its menu entry once this server answers for accounts. */
export function setupAccount(dialog: HTMLDialogElement, menuButton: HTMLButtonElement) {
  const body = dialog.querySelector<HTMLElement>('.account-body')!;
  const status = dialog.querySelector<HTMLElement>('.account-status')!;
  const menuName = element('small');
  menuButton.append(menuName);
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

  function osmOnly(current: WaylineAccount) {
    const port = element('section', 'account-section');
    port.append(
      element('h3', '', 'Make it a Wayline account'),
      element('p', '', 'Add a username and password so you can also sign in without OpenStreetMap. It stays the same account, and OpenStreetMap stays linked.'),
      form([username('username'), newPassword()], 'Add username and password',
        ({ username: name, password }) => addCredentials(name, password),
        () => setStatus('Your account now has a username and password.')),
    );
    return [
      element('p', 'account-who', `Signed in with OpenStreetMap as ${current.osm?.name ?? 'your OpenStreetMap account'}.`),
      port, signOutButton(current), deleteSection(current),
    ];
  }

  function full(current: WaylineAccount) {
    const osm = element('section', 'account-section');
    osm.append(element('h3', '', 'OpenStreetMap'));
    if (current.osm) {
      const line = element('p', '', `Linked to ${current.osm.name}. You can sign in with it and edit places. `);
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
      element('p', 'account-who', `Signed in as ${current.username}.`),
      osm, password, signOutButton(current), deleteSection(current),
    ];
  }

  function render() {
    menuName.textContent = account ? account.username ?? account.osm?.name ?? '' : '';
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
    menuButton.hidden = account === undefined;
    render();
  }

  onSessionChange((note) => {
    if (note.type === 'failed') setStatus(note.error ?? 'Sign-in did not finish.');
    else if (note.type === 'signed-in') {
      setStatus(note.error ? `OpenStreetMap wasn’t linked: ${note.error}` : '');
      void refresh();
    }
  });
  dialog.addEventListener('close', () => setStatus(''));
  void refresh();

  return function openAccount() {
    render();
    dialog.showModal();
    void refresh();
  };
}
