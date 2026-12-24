// The account settings page: a list of sections beside the open one, or on a narrow screen one after the other. Each
// section holds one subject, and each row in it one thing: what it is, how it stands, and one button.
import './account-settings.css';
import { button, currentPassword, newPassword, username, type Field } from './account';
import {
  addCredentials, changePassword, deleteAccount, maximumPictureBytes, pictureTypes, retireReviewKey, setPicture,
  unlinkOsm, uploadPicture, useReviewKey, type AccountReviewKey, type AccountReviewKeys, type WaylineAccount,
} from './account-api';
import type { ListSync } from './list-sync';
import { listSyncSettingsSection } from './list-sync-settings';
import { drawAccountPicture, osmProfileUrl } from './account-picture';
import { accountName } from './account-picture-rules';
import { accountAddress, accountSections, type AccountSection } from './address';
import { keyFile, mapCompleteKey, readKeyFile, reviewerPage, type ReviewJwk } from './mangrove';
import { claimIdentity, didKey, findIdentity, identityPage, linkedIdentity, mangroveAccountPage } from './mangrove-link';
import osmLogo from './openstreetmap-logo.svg';
import { ownPreferences, signedInUser } from './osm-api';
import { accountReviewKeys, setReviewKeys, signingKey } from './review-key';
import { element, externalLink, icon, message } from './ui';
import { currentSession, signOut as signOutOfWikimedia, uploadsEnabled } from './wikimedia-auth';

/** What the page needs from the Account dialog it sits in. */
type Page = {
  account: WaylineAccount;
  section?: AccountSection;
  /** Whether people can sign in to this server with OpenStreetMap. */
  osmAccounts: boolean;
  /** Loads what syncs the saved lists, where the page has it. */
  listSync?: () => Promise<ListSync>;
  go: (section?: AccountSection) => void;
  setStatus: (text?: string) => void;
  form: (fields: Field[], submit: string, run: (values: Record<string, string>) => Promise<WaylineAccount | null>,
    after?: (result: WaylineAccount | null) => void) => HTMLFormElement;
  osmButton: (text: string, link: boolean, className?: string) => HTMLButtonElement;
  forgetOsm: (previous: WaylineAccount) => Promise<void>;
  /** Keeps what a change answered with, and draws the page again. */
  changed: (account: WaylineAccount | null) => void;
};

const names: Record<AccountSection, string> = {
  profile: 'Profile',
  connections: 'Connected accounts',
  sync: 'Synced lists',
  security: 'Sign-in and security',
};

type Row = {
  name: string;
  /** How it stands now, in a few words. */
  state: string | Node;
  logo?: Element;
  /** What the row's button says, and the button itself when it does one thing rather than opening the details. */
  action?: string | HTMLElement;
  details?: Node[];
};

let rows = 0;

/** One thing in a section. Its button opens the details under it, unless the row brings a button of its own. */
function settingsRow({ name, state, logo, action, details }: Row) {
  const row = element('div', 'account-row');
  if (logo) {
    const mark = element('span', 'account-row-logo');
    mark.append(logo);
    row.append(mark);
  }
  const text = element('div', 'account-row-text');
  const line = element('p');
  line.append(state);
  text.append(element('h4', '', name), line);
  row.append(text);
  if (action instanceof HTMLElement) {
    action.classList.add('account-row-action');
    action.setAttribute('aria-label', `${action.textContent} ${name}`);
    row.append(action);
  } else if (action && details) {
    const panel = element('div', 'account-row-details');
    panel.id = `account-row-${++rows}`;
    panel.hidden = true;
    panel.append(...details);
    const control = button(action, () => {
      panel.hidden = !panel.hidden;
      control.setAttribute('aria-expanded', String(!panel.hidden));
    }, 'account-row-action');
    // Read out of the row, "Change" alone wouldn't say what it changes.
    control.setAttribute('aria-label', `${action} ${name}`);
    control.setAttribute('aria-expanded', 'false');
    control.setAttribute('aria-controls', panel.id);
    row.append(control, panel);
  }
  return row;
}

function actionList(...controls: Element[]) {
  const list = element('div', 'account-row-actions');
  list.append(...controls);
  return list;
}

/** The picture: upload one, copy the OpenStreetMap one, or go back to the letter. Older servers keep none. */
function profile({ account, setStatus, changed }: Page) {
  const card = element('div', 'account-profile');
  const picture = element('span', 'account-picture-large');
  drawAccountPicture(picture, account);
  const text = element('div', 'account-row-text');
  text.append(element('h4', '', accountName(account)),
    element('p', '', account.username ? `@${account.username}` : 'Signed in with OpenStreetMap'));
  card.append(picture, text);
  if (account.picture === undefined) return [card];

  const change = (run: () => Promise<WaylineAccount | null>) => {
    actions.inert = true;
    setStatus('');
    run().then(changed, (error: unknown) => {
      actions.inert = false;
      setStatus(message(error));
    });
  };
  const file = element('input');
  file.type = 'file';
  file.accept = pictureTypes.join(',');
  file.hidden = true;
  file.addEventListener('change', () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    if (!pictureTypes.includes(chosen.type)) setStatus('Choose a PNG, JPEG, WebP or GIF picture.');
    else if (chosen.size > maximumPictureBytes) setStatus('Pictures can be up to 5 MB.');
    else change(() => uploadPicture(chosen));
  });
  const actions = actionList(file, button('Upload a picture', () => file.click()));
  if (account.osm) {
    actions.append(button(account.picture === 'osm' ? 'Get your OpenStreetMap picture again' : 'Use your OpenStreetMap picture',
      () => change(() => setPicture('osm'))));
  }
  if (account.picture !== 'letter') actions.append(button('Remove picture', () => change(() => setPicture('letter'))));
  // What can be done with the picture stays out of the way until it's asked for.
  const panel = element('div', 'account-profile-picture');
  panel.id = 'account-picture-options';
  panel.hidden = true;
  panel.append(actions, element('p', 'account-note', 'Only you can see your picture until you write a review. Then it shows with your '
    + 'reviews. Wayline keeps its own small copy, without any details from the original file.'));
  const toggle = button('Change picture', () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
  }, 'account-row-action');
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-controls', panel.id);
  // The picture opens them too. The button is the one way there by keyboard, so the picture isn't a second stop.
  picture.classList.add('account-picture-opens');
  picture.addEventListener('click', () => toggle.click());
  card.append(toggle);
  return [card, panel];
}

/** A logo drawn in one colour, which follows the theme's ink. */
function logoMark(name: 'mangrove' | 'wikimedia-commons') {
  return element('span', `account-logo-mark account-logo-${name}`);
}

function osmRow({ account, osmAccounts, go, setStatus, osmButton, forgetOsm, changed }: Page) {
  const logo = element('img');
  logo.src = osmLogo;
  logo.alt = '';
  const name = 'OpenStreetMap';
  if (!account.osm) {
    return settingsRow(osmAccounts
      ? { name, logo, state: 'Sign in with it and edit places', action: osmButton('Connect', true, '') }
      : { name, logo, state: 'Not available on this server' });
  }
  const line = element('p', '', 'You can sign in to Wayline with it and edit places. ');
  line.append(externalLink('Your OpenStreetMap profile', osmProfileUrl(account.osm.name)));
  const details: Node[] = [line];
  if (account.username) {
    details.push(actionList(button('Disconnect', () => {
      setStatus('');
      unlinkOsm().then(async (result) => {
        await forgetOsm(account);
        changed(result);
      }, (error: unknown) => setStatus(message(error)));
    }, 'text-button account-danger')));
  } else {
    const note = element('p', 'account-note', 'It’s how you sign in, so it can’t be disconnected until you ');
    note.append(button('add a username and password', () => go('security')), '.');
    details.push(note);
  }
  return settingsRow({ name, logo, state: `Connected as ${account.osm.name}`, action: 'Manage', details });
}

/**
 * The account's reviewer on Mangrove: the key its reviews are signed with. The person can link it to a Mangrove
 * account they already have, bring a key from a file or MapComplete, download it, or stop using it.
 */
function mangroveRow({ account, setStatus }: Page) {
  const holder = element('div');
  holder.hidden = true;
  /** The Mangrove identity the current key is linked to. */
  let identity: string | undefined;
  /** Whether the person is off adding the key to their Mangrove account. */
  let linking = false;
  /** Whether the account was linked just now, which the row says once. */
  let justLinked = false;
  let shown: AccountReviewKeys | undefined;

  const opened = () => holder.querySelector('.account-row-action')?.getAttribute('aria-expanded') === 'true';
  /** Runs a change, keeping the row from a second press until it's done. */
  const run = (work: () => Promise<void>) => {
    setStatus('');
    holder.inert = true;
    work().catch((error: unknown) => setStatus(message(error))).finally(() => {
      holder.inert = false;
      const success = holder.querySelector<HTMLElement>('.account-success');
      success?.scrollIntoView({ block: 'nearest' });
      // Whatever was pressed may be gone, so the keyboard carries on from what it did, or from the row.
      if (document.activeElement === document.body) {
        (success ?? holder.querySelector<HTMLElement>('.account-row-action'))?.focus({ preventScroll: true });
      }
    });
  };
  const change = (work: () => Promise<AccountReviewKeys>) => run(async () => {
    const known = await work();
    setReviewKeys(account.id, known);
    linking = false;
    lookUp(known);
  });

  /** Draws the row, then asks Mangrove whether the key is linked, as the person can undo that there. */
  function lookUp(known: AccountReviewKeys) {
    identity = undefined;
    draw(known);
    const key = known.current?.publicKey;
    if (!key) return;
    linkedIdentity(key).then((did) => {
      if (!did || identity || linking || shown?.current?.publicKey !== key) return;
      identity = did;
      draw(shown);
    }, () => { /* Without an answer the row offers to link it, which does no harm if it already is. */ });
  }

  /** Draws the account as linked, and says so under the row, where the person pressed. */
  const linked = (did: string, known: AccountReviewKeys) => {
    identity = did;
    linking = false;
    justLinked = true;
    draw(known);
    justLinked = false;
  };

  /** Linking, step one: a key to link, and the Mangrove account page opened with it filled in. */
  const startLinking = () => {
    // Opened straight from the press, or the browser would block it; the address follows once there's a key.
    const tab = window.open('', '_blank');
    run(async () => {
      try {
        const { key } = await signingKey(account.id);
        const known = await accountReviewKeys(account.id);
        // It may be linked already, such as from another device, and then there's nothing to do on that page.
        const did = known.current && await linkedIdentity(known.current.publicKey).catch(() => undefined);
        if (did) {
          tab?.close();
          linked(did, known);
          return;
        }
        if (tab) {
          tab.opener = null;
          tab.location.href = mangroveAccountPage(key);
        }
        linking = true;
        draw(known);
      } catch (error) {
        tab?.close();
        throw error;
      }
    });
  };

  /** Linking, step two: what to do on that page, and the identity to bring back from it. */
  const linkingSteps = (current: AccountReviewKey, known: AccountReviewKeys) => {
    const steps = element('ol', 'account-steps');
    // Mangrove's page only offers to add a key it doesn't list yet.
    const add = element('li', '', 'On your Mangrove account page, sign in. If it asks to “Add the key an app proposes”, press “Add the key”. '
      + 'If Wayline’s key, ending in ');
    add.append(element('code', '', didKey(current.key).slice(-6)),
      ', is already listed under “Keys of your own”, there’s nothing to add. ',
      externalLink('Open your Mangrove account page', mangroveAccountPage(current.key)),
      '. Reviews you wrote there before will show your Wayline picture too.');
    const bring = element('li', '', 'Copy the Identity at the top of that page and paste it here.');
    const form = element('form', 'account-form');
    const label = element('label', 'account-field', 'Your Mangrove identity');
    const input = element('input');
    input.name = 'identity';
    input.placeholder = 'did:plc:…';
    input.autocomplete = 'off';
    input.autocapitalize = 'none';
    input.spellcheck = false;
    input.required = true;
    label.append(input);
    const buttons = element('div', 'account-form-buttons');
    const finish = element('button', 'primary-button', 'Finish linking');
    finish.type = 'submit';
    buttons.append(finish, button('Cancel', () => {
      linking = false;
      setStatus('');
      draw(known);
    }));
    form.append(label, buttons);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      run(async () => {
        const did = await findIdentity(input.value);
        await claimIdentity(current.key, did);
        linked(did, known);
      });
    });
    bring.append(form);
    steps.append(add, bring);
    return steps;
  };

  /** The key itself, for people who keep their own. */
  const keyPart = (known: AccountReviewKeys) => {
    const switchTo = (key: ReviewJwk, where: string) => {
      if (known.current && !window.confirm(`Use the Mangrove reviewer from ${where} for your reviews from now on? `
        + 'Reviews you wrote as your current reviewer stay on Mangrove, but no longer count as yours here. '
        + 'You can still edit or delete them in Wayline. Download your current key first if you want to keep it.')) return;
      change(() => useReviewKey(key));
    };
    const file = element('input');
    file.type = 'file';
    file.accept = '.json,application/json';
    file.hidden = true;
    file.addEventListener('change', () => {
      const chosen = file.files?.[0];
      file.value = '';
      if (!chosen) return;
      chosen.text().then((text) => switchTo(readKeyFile(text), 'that file'))
        .catch((error: unknown) => setStatus(message(error)));
    });
    const actions = actionList(file, button(known.current ? 'Use another Mangrove key' : 'Use a Mangrove key file', () => file.click()));
    if (account.osm && signedInUser()?.id === account.osm.id) {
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
      const { key } = known.current;
      actions.append(button('Download your key', () => {
        const link = element('a');
        link.href = URL.createObjectURL(new Blob([keyFile(key)], { type: 'application/json' }));
        link.download = 'mangrove-key.json';
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      }), button('Stop using this key', () => {
        if (!window.confirm('Stop using this Mangrove reviewer? Your next review starts a new one. '
          + 'Reviews you wrote stay on Mangrove, and you can still edit or delete them in Wayline.')) return;
        change(retireReviewKey);
      }, 'text-button account-danger'));
    }
    const part = element('details', 'account-key');
    part.append(element('summary', '', known.current ? 'Your review key' : 'Use a key you already have'), actions);
    return part;
  };

  function draw(known: AccountReviewKeys) {
    shown = known;
    const { current } = known;
    const line = element('p');
    const details: Node[] = [line];
    if (current && identity) {
      if (justLinked) {
        const success = element('p', 'account-success');
        success.setAttribute('role', 'status');
        success.tabIndex = -1;
        success.append(icon('check'), 'Your Mangrove account is linked.');
        details.unshift(success);
      }
      line.append('Reviews you write here and with your Mangrove account count as one reviewer. ',
        externalLink('Your reviews on Mangrove', identityPage(identity)));
      const unlink = element('p', '', 'To unlink it, remove the key ending in ');
      unlink.append(element('code', '', didKey(current.key).slice(-6)), ' on your ',
        externalLink('Mangrove account page', mangroveAccountPage()), '. That can take a day to show here.');
      details.push(unlink);
    } else {
      line.append('Your reviews are published on Mangrove, the open review site. ');
      if (current) line.append(externalLink('Your reviews on Mangrove', reviewerPage(current.publicKey)));
      else line.append('Your first review makes a reviewer for you there.');
      if (current && linking) details.push(linkingSteps(current, known));
      else {
        details.push(element('p', '', 'Already have a Mangrove account? Link it, and your reviews here and there count as one reviewer.'),
          button('Link your Mangrove account', startLinking, 'primary-button'));
      }
    }
    details.push(keyPart(known), element('p', 'account-note', 'Your reviews and the name and picture on them are public. '
      + 'Whoever runs this Wayline server can read your review key, and could post reviews in your name with it.'));
    const row = settingsRow({
      name: 'Mangrove',
      logo: logoMark('mangrove'),
      state: current ? identity ? 'Linked to your Mangrove account' : `You review as ${accountName(account)}` : 'Not connected',
      action: current ? 'Manage' : 'Set up',
      details,
    });
    const open = opened();
    holder.hidden = false;
    holder.replaceChildren(row);
    if (open) row.querySelector<HTMLButtonElement>('.account-row-action')?.click();
  }

  // A server without review keys (the older accounts service) leaves the row out.
  accountReviewKeys(account.id).then(lookUp, () => holder.remove());
  return holder;
}

/** Photo uploads use the person's own Wikimedia account, which this tab forgets when it closes. */
function wikimediaRow(page: Page): HTMLElement[] {
  if (!uploadsEnabled()) return [];
  const session = currentSession();
  return [settingsRow({
    name: 'Wikimedia',
    logo: logoMark('wikimedia-commons'),
    state: session ? `Connected as ${session.username} until you close this tab` : 'You’ll sign in when you add a photo',
    ...(session ? {
      action: button('Disconnect', () => {
        signOutOfWikimedia();
        page.changed(page.account);
      }, ''),
    } : {}),
  })];
}

/** How the saved lists reach the person's other devices, and private sync. */
function sync({ account, listSync, setStatus }: Page) {
  const holder = element('div', 'account-sync');
  if (listSync) listSyncSettingsSection(holder, { load: listSync, setStatus, button, name: accountName(account) });
  return [holder];
}

function security({ account, setStatus, form, forgetOsm, changed }: Page) {
  const password = account.username
    ? settingsRow({
      name: 'Password',
      state: `You sign in as ${account.username}`,
      action: 'Change',
      details: [form([currentPassword('Current password'), newPassword('New password')], 'Change password',
        ({ current, password: next }) => changePassword(current, next),
        () => setStatus('Your password is changed, and other devices are signed out.'))],
    })
    : settingsRow({
      name: 'Username and password',
      state: 'Not set. You sign in with OpenStreetMap.',
      action: 'Add',
      details: [element('p', '', 'So you can also sign in without OpenStreetMap. It stays the same account, and OpenStreetMap stays connected.'),
        form([username('username'), newPassword()], 'Add username and password',
          ({ username: name, password: next }) => addCredentials(name, next),
          () => setStatus('Your account now has a username and password.'))],
    });
  const warning = element('p', '', 'You can’t undo this. Your OpenStreetMap account and edits stay as they are.');
  const deleting = settingsRow({
    name: 'Delete account',
    state: 'Removes your Wayline account from this server',
    action: 'Delete…',
    details: account.hasPassword
      ? [warning, form([currentPassword('Your password')], 'Delete account', ({ current }) => deleteAccount(current),
        () => { void forgetOsm(account); })]
      : [warning, button('Delete account', () => {
        setStatus('');
        deleteAccount().then(async () => {
          await forgetOsm(account);
          changed(null);
        }, (error: unknown) => setStatus(message(error)));
      }, 'primary-button')],
  });
  deleting.classList.add('account-row-apart');
  return [password, deleting];
}

/** The list of sections and the open one. Without a section the first is open, which a narrow screen leaves out. */
export function settingsPage(page: Page): HTMLElement[] {
  const open = page.section ?? 'profile';
  const nav = element('nav', 'account-settings-nav');
  nav.setAttribute('aria-label', 'Account settings');
  for (const section of accountSections) {
    const link = element('a', '', names[section]);
    link.href = accountAddress(section);
    link.dataset.section = section;
    if (section === open) link.setAttribute('aria-current', 'page');
    link.append(icon('chevron-right'));
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      page.go(section);
    });
    nav.append(link);
  }
  const content = element('section', 'account-settings-section');
  const heading = element('h3', '', names[open]);
  heading.id = 'account-section-title';
  heading.tabIndex = -1;
  content.setAttribute('aria-labelledby', heading.id);
  content.append(heading, ...(open === 'profile' ? profile(page)
    : open === 'connections' ? [osmRow(page), mangroveRow(page), ...wikimediaRow(page)]
      : open === 'sync' ? sync(page) : security(page)));
  for (const part of [nav, content]) part.toggleAttribute('data-chosen', Boolean(page.section));
  return [nav, content];
}
