// The Synced lists section of the account settings. By default the home server holds the key, and this says so. Private
// sync is off until the person turns it on, and the screen that turns it on says first what it costs.
import type { ListSync } from './list-sync';
import { element, message } from './ui';

type Helpers = {
  load: () => Promise<ListSync>;
  setStatus: (text?: string) => void;
  button: (text: string, click: () => void, className?: string) => HTMLButtonElement;
  /** The account's name, for the passkey. */
  name: string;
};

export function listSyncSettingsSection(section: HTMLElement, { load, setStatus, button, name }: Helpers) {
  const passkeys = typeof window.PublicKeyCredential === 'function';
  const act = (sync: ListSync, run: () => Promise<void>) => {
    setStatus('');
    section.inert = true;
    run().then(() => draw(sync), (error: unknown) => {
      // Closing the browser's passkey prompt isn't a problem to report.
      if (!(error instanceof DOMException && error.name === 'NotAllowedError')) setStatus(message(error));
      draw(sync);
    });
  };
  // No connection, or a server that doesn't sync lists.
  const notSyncing = () => {
    section.inert = false;
    section.replaceChildren(element('p', '', 'Your saved lists aren’t syncing right now. They stay on this device.'));
  };
  const draw = (sync: ListSync) => {
    sync.mode().then((mode) => {
      section.inert = false;
      if (mode === 'off') {
        notSyncing();
        return;
      }
      const actions = element('div', 'account-row-actions');
      if (mode === 'server') {
        const line = element('p', '', 'Your saved lists sync to your other signed-in devices through this server. '
          + 'The server keeps the key that encrypts them, so whoever runs it could read your lists.');
        if (passkeys) actions.append(button('Turn on private sync', () => confirmPrivate(sync)));
        section.replaceChildren(line, actions);
        if (!passkeys) section.append(element('p', 'account-note', 'Private sync needs a passkey, which this browser can’t use.'));
        return;
      }
      const off = button('Turn off private sync', () => {
        if (!window.confirm('Turn off private sync? Your lists will sync through this server again, '
          + 'and whoever runs it could read them.')) return;
        act(sync, () => sync.turnOffPrivate());
      });
      if (mode === 'private') {
        const count = sync.passkeyCount();
        if (passkeys) actions.append(button('Add another passkey', () => act(sync, () => sync.addPasskey(name))));
        actions.append(off);
        section.replaceChildren(element('p', '', 'Private sync is on. Only your devices hold the key to your lists, '
          + 'so this server can’t read them. A new device unlocks them with your passkey.'),
        element('p', 'account-note', (count === 1 ? 'One passkey unlocks your lists.' : `${count} passkeys unlock your lists.`)
          + ' Adding one from another passkey manager means losing one passkey doesn’t lose your lists.'),
        actions);
        return;
      }
      if (passkeys) actions.append(button('Unlock with passkey', () => act(sync, () => sync.unlockPrivate()), 'primary-button'));
      actions.append(off);
      section.replaceChildren(element('p', '', passkeys
        ? 'Private sync is on. Unlock it with your passkey to sync your lists on this device.'
        : 'Private sync is on, and this browser can’t use passkeys, so your lists don’t sync here. They stay on this device.'),
      actions);
    }, notSyncing);
  };
  const confirmPrivate = (sync: ListSync) => {
    setStatus('');
    const risks = element('ul', 'account-list-sync-risks');
    risks.append(
      element('li', '', 'If you lose every passkey for it and every signed-in device, your synced lists are gone. No one can get them back, including whoever runs this server.'),
      element('li', '', 'Browsers that can’t use passkeys stop syncing your lists. They keep what they already have.'),
    );
    const actions = element('div', 'account-row-actions');
    actions.append(
      button('Make a passkey and turn on', () => act(sync, () => sync.turnOnPrivate(name)), 'primary-button'),
      button('Cancel', () => draw(sync)),
    );
    section.replaceChildren(element('h4', '', 'Turn on private sync?'),
      element('p', '', 'Only your devices will hold the key to your lists, kept safe by a new passkey. '
        + 'This server will no longer be able to read them. Before you turn it on:'),
      risks, actions);
    section.querySelector<HTMLElement>('.primary-button')?.focus();
  };
  load().then(draw, notSyncing);
}
