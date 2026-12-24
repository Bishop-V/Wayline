// The Account dialog. Signed out, it holds the sign-in and create-account forms. Signed in, it opens as a small menu
// under the account button (picture, name, Manage your account, Sign out), and Manage your account turns it into the
// account settings: picture, OpenStreetMap link, password and deleting the account.
import './account.css';
import {
  addCredentials, changePassword, createAccount, currentAccount, deleteAccount, maximumPictureBytes, minimumPassword,
  pictureTypes, retireReviewKey, setPicture, signInWithPassword, signOutOfAccount, unlinkOsm, uploadPicture, useReviewKey,
  type AccountReviewKeys, type WaylineAccount,
} from './account-api';
import { keyFile, mapCompleteKey, readKeyFile, reviewerPage, type ReviewJwk } from './mangrove';
import { accountReviewKeys, setReviewKeys } from './review-key';
import { drawAccountPicture, osmProfileUrl } from './account-picture';
import { accountName } from './account-picture-rules';
import osmLogo from './openstreetmap-logo.svg';
import { osmButtonLogo } from './osm-logo';
import {
  loginAvailable, onSessionChange, ownPreferences, signedInUser, signIn as signInToOsm, signOut as signOutOfOsm, testServer,
} from './osm-api';
import { element, externalLink, icon, message } from './ui';
import type { ListSync } from './list-sync';

type Field = { name: string; label: string; type?: 'text' | 'password'; autocomplete: AutoFill; hint?: string };

const username = (autocomplete: AutoFill = 'username'): Field => ({ name: 'username', label: 'Username', autocomplete });
const newPassword = (label = 'Password'): Field => ({
  name: 'password', label, type: 'password', autocomplete: 'new-password', hint: `At least ${minimumPassword} characters`,
});
const currentPassword = (label = 'Password'): Field => ({ name: 'current', label, type: 'password', autocomplete: 'current-password' });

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
  const title = dialog.querySelector<HTMLElement>('#account-title')!;
  const back = dialog.querySelector<HTMLButtonElement>('.account-back')!;
  // Wayline accounts sign in on the main OpenStreetMap server; ?osm=test keeps OpenStreetMap in the browser only.
  const osmAccounts = loginAvailable && !testServer;
  let account: WaylineAccount | null | undefined;
  let mode: 'sign-in' | 'create' = 'sign-in';
  /** Signed in: the small menu, or the account settings. */
  let view: 'menu' | 'settings' = 'menu';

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
        dialog.close();
        render();
      }, (error: unknown) => setStatus(message(error)));
    }, 'account-menu-row');
  }

  function openSettings() {
    view = 'settings';
    setStatus('');
    render();
    placeDialog();
    body.querySelector<HTMLElement>('button, a, summary')?.focus();
  }

  /** The signed-in menu: picture, name, Manage your account and Sign out, like a map app's account menu. */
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
    edit.addEventListener('click', openSettings);
    pictureWrap.append(picture, edit);
    const names = element('div', 'account-card-names');
    names.append(element('p', 'account-card-name', accountName(current)));
    names.append(element('p', 'account-card-handle', current.username
      ? `@${current.username}` : 'Signed in with OpenStreetMap'));
    card.append(pictureWrap, names);
    const manage = button('Manage your account', openSettings, 'account-manage');
    const signOut = signOutButton(current);
    signOut.prepend(icon('log-out'));
    const privacy = button('Privacy', () => {
      dialog.close();
      document.querySelector<HTMLElement>('[data-about]')?.click();
    }, 'text-button account-privacy');
    return [card, manage, signOut, privacy];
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

  /** Runs a picture change, keeping the section from a second press until it's done. */
  function changePicture(section: HTMLElement, run: () => Promise<WaylineAccount | null>) {
    section.inert = true;
    setStatus('');
    run().then((result) => {
      account = result;
      render();
    }, (error: unknown) => {
      section.inert = false;
      setStatus(message(error));
    });
  }

  /** The picture: upload one, copy the OpenStreetMap one, or go back to the letter. Older servers keep none. */
  function pictureSection(current: WaylineAccount): HTMLElement[] {
    if (current.picture === undefined) return [];
    const section = element('section', 'account-section account-picture-settings');
    const preview = element('span', 'account-picture-large');
    drawAccountPicture(preview, current);
    const actions = element('div', 'account-picture-actions');
    const file = element('input');
    file.type = 'file';
    file.accept = pictureTypes.join(',');
    file.hidden = true;
    file.addEventListener('change', () => {
      const chosen = file.files?.[0];
      file.value = '';
      if (!chosen) return;
      if (!pictureTypes.includes(chosen.type)) {
        setStatus('Choose a PNG, JPEG, WebP or GIF picture.');
        return;
      }
      if (chosen.size > maximumPictureBytes) {
        setStatus('Pictures can be up to 5 MB.');
        return;
      }
      changePicture(section, () => uploadPicture(chosen));
    });
    actions.append(file, button('Upload a picture', () => file.click()));
    if (current.osm) {
      actions.append(button(current.picture === 'osm' ? 'Get your OpenStreetMap picture again' : 'Use your OpenStreetMap picture',
        () => changePicture(section, () => setPicture('osm'))));
    }
    if (current.picture !== 'letter') {
      actions.append(button('Remove picture', () => changePicture(section, () => setPicture('letter'))));
    }
    const row = element('div', 'account-picture-row');
    row.append(preview, actions);
    section.append(element('h3', '', 'Picture'), row,
      element('p', 'account-note', 'Your picture shows with your reviews once you write one. Until then, only you can see it. '
        + 'Wayline keeps its own small copy, without any details from the original file.'));
    return [section];
  }

  function osmSection(current: WaylineAccount) {
    const osm = element('section', 'account-section');
    osm.append(element('h3', '', 'OpenStreetMap'));
    if (current.osm) {
      osm.append(osmProfile(current.osm.name));
      const line = element('p', '', 'You can sign in with it and edit places. ');
      if (current.username) {
        line.append(button('Unlink', () => {
          setStatus('');
          unlinkOsm().then(async (result) => {
            await forgetOsm(current);
            account = result;
            render();
          }, (error: unknown) => setStatus(message(error)));
        }));
      }
      osm.append(line);
    } else if (osmAccounts) {
      osm.append(element('p', '', 'Link your OpenStreetMap account to sign in with it and to edit places.'), osmButton('Link OpenStreetMap', true));
    } else {
      osm.append(element('p', '', 'Linking OpenStreetMap isn’t available on this server.'));
    }
    return osm;
  }

  /**
   * The account's reviewer on Mangrove: the key its reviews are signed with, which the person can bring from a key
   * file or MapComplete, download, or stop using.
   */
  function reviewSection(current: WaylineAccount) {
    const section = element('section', 'account-section account-reviews');
    section.hidden = true;
    const draw = (known: AccountReviewKeys) => {
      section.hidden = false;
      const name = accountName(current);
      const actions = element('div', 'account-review-actions');
      const file = element('input');
      file.type = 'file';
      file.accept = '.json,application/json';
      file.hidden = true;
      const change = (run: () => Promise<AccountReviewKeys>) => {
        setStatus('');
        section.inert = true;
        run().then((result) => {
          setReviewKeys(current.id, result);
          section.inert = false;
          draw(result);
        }, (error: unknown) => {
          section.inert = false;
          setStatus(message(error));
        });
      };
      const switchTo = (key: ReviewJwk, where: string) => {
        if (known.current && !window.confirm(`Use the Mangrove reviewer from ${where} for your reviews from now on? `
          + 'Reviews you wrote as your current reviewer stay on Mangrove, but no longer count as yours here. '
          + 'You can still edit or delete them in Wayline. Download your current key first if you want to keep it.')) return;
        change(() => useReviewKey(key));
      };
      file.addEventListener('change', () => {
        const chosen = file.files?.[0];
        file.value = '';
        if (!chosen) return;
        chosen.text().then((text) => switchTo(readKeyFile(text), 'that file'))
          .catch((error: unknown) => setStatus(message(error)));
      });
      actions.append(file, button(known.current ? 'Use another Mangrove key' : 'Use a Mangrove key file', () => file.click()));
      if (current.osm && signedInUser()?.id === current.osm.id) {
        actions.append(button('Use your MapComplete reviewer', () => {
          setStatus('');
          ownPreferences().then((preferences) => {
            const key = mapCompleteKey(preferences);
            if (!key) setStatus('Your OpenStreetMap account has no MapComplete reviewer.');
            else switchTo(key, 'MapComplete');
          }, (error: unknown) => setStatus(message(error)));
        }));
      }
      if (known.current) {
        const key = known.current.key;
        actions.append(button('Download your key', () => {
          const link = element('a');
          link.href = URL.createObjectURL(new Blob([keyFile(key)], { type: 'application/json' }));
          link.download = 'mangrove-key.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        }));
        actions.append(button('Stop using this key', () => {
          if (!window.confirm('Stop using this Mangrove reviewer? Your next review starts a new one. '
            + 'Reviews you wrote stay on Mangrove, and you can still edit or delete them in Wayline.')) return;
          change(retireReviewKey);
        }));
      }
      const line = element('p');
      if (known.current) {
        line.append(`Your reviews on Mangrove are signed as one reviewer, under the name ${name}. `,
          externalLink('Your reviews on Mangrove', reviewerPage(known.current.publicKey)));
      } else {
        line.append('Your first review gives your account a reviewer on Mangrove, the open review site. '
          + 'If you already review there, you can use that reviewer instead.');
      }
      section.replaceChildren(element('h3', '', 'Reviews'), line, actions, element('p', 'account-note',
        'Your reviews and the name on them are public, and while you have a reviewer, Wayline shows your profile picture with them. '
        + 'Whoever runs this Wayline server can read your review key, and could post reviews in your name with it.'));
    };
    // A server without review keys (the older accounts service) leaves the section out.
    accountReviewKeys(current.id).then(draw, () => section.remove());
    return section;
  }

  /**
   * Synced lists: by default the server holds the key, and says so. Private sync is off until the person turns it on,
   * and the screen that turns it on says first what it costs.
   */
  function listSyncSection(current: WaylineAccount) {
    const section = element('section', 'account-section account-list-sync');
    section.hidden = true;
    const load = listSyncSettings;
    if (!load) return section;
    // Loaded with the sync code, so it costs nothing at startup.
    void import('./list-sync-settings').then(({ listSyncSettingsSection }) => listSyncSettingsSection(section, {
      load, setStatus, button, name: accountName(current),
    }), () => section.remove());
    return section;
  }

  /** Account settings: picture, OpenStreetMap, reviews, synced lists, password, deleting the account. */
  function settings(current: WaylineAccount) {
    const parts: HTMLElement[] = [...pictureSection(current), osmSection(current), reviewSection(current), listSyncSection(current)];
    if (current.username) {
      const password = element('details', 'account-section');
      password.append(element('summary', '', 'Change password'),
        form([currentPassword('Current password'), newPassword('New password')], 'Change password',
          ({ current: old, password: next }) => changePassword(old, next),
          () => setStatus('Your password is changed, and other devices are signed out.')));
      parts.push(password);
    } else {
      const port = element('details', 'account-section');
      port.append(
        element('summary', '', 'Add a username and password'),
        element('p', '', 'So you can also sign in without OpenStreetMap. It stays the same account, and OpenStreetMap stays linked.'),
        form([username('username'), newPassword()], 'Add username and password',
          ({ username: name, password }) => addCredentials(name, password),
          () => setStatus('Your account now has a username and password.')),
      );
      parts.push(port);
    }
    parts.push(deleteSection(current));
    return parts;
  }

  /** The menu sits under the account button; everything else sits in the middle of the window. */
  function placeDialog() {
    const where = account && view === 'menu' ? 'menu' : 'centre';
    dialog.dataset.view = where;
    back.hidden = !(account && view === 'settings');
    title.textContent = !account ? (mode === 'create' ? 'Create an account' : 'Sign in') : view === 'settings' ? 'Your account' : 'Account';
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
  });
  back.addEventListener('click', () => {
    view = 'menu';
    setStatus('');
    render();
    body.querySelector<HTMLElement>('.account-manage')?.focus();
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
  void refresh();

  return function openAccount() {
    if (dialog.open) {
      dialog.close();
      return;
    }
    view = 'menu';
    render();
    if (app) app.inert = true;
    dialog.show();
    void refresh();
  };
}
