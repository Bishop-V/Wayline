// Account pictures: the account's first letter on a colour, or the picture this server keeps for the account (a copy
// of its OpenStreetMap profile's picture, or one it uploaded). The browser only ever loads it from this server.
import { pictureAddress, type WaylineAccount } from './account-api';
import { accountName, firstLetter, letterColour } from './account-picture-rules';
import { accountOsmWebsite } from './osm-api';
import { element } from './ui';

/** The account's OpenStreetMap profile page. */
export function osmProfileUrl(name: string) {
  return `${accountOsmWebsite}/user/${encodeURIComponent(name)}`;
}

/**
 * Draws the account's picture into `node`: the letter first, then the stored picture once it loads. A picture that
 * fails to load leaves the letter.
 */
export function drawAccountPicture(node: HTMLElement, account: WaylineAccount) {
  node.classList.add('account-picture');
  node.style.setProperty('--letter-colour', letterColour(account.id));
  const letter = element('span', 'account-letter', firstLetter(accountName(account)));
  letter.setAttribute('aria-hidden', 'true');
  node.replaceChildren(letter);
  const address = pictureAddress(account);
  if (!address) return;
  const image = element('img');
  image.alt = '';
  image.decoding = 'async';
  image.addEventListener('load', () => { if (node.contains(letter)) node.replaceChildren(image); }, { once: true });
  image.src = address;
}
