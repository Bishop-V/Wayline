import osmLogo from './openstreetmap-logo.svg';
import { element } from './ui';

/** Decorative OpenStreetMap logo sized for primary sign-in and account-linking buttons. */
export function osmButtonLogo(): HTMLImageElement {
  const logo = element('img', 'osm-button-logo');
  logo.src = osmLogo;
  logo.alt = '';
  logo.width = 20;
  logo.height = 20;
  return logo;
}
