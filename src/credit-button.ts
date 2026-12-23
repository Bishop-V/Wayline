// Credits that a licence asks for, kept off the page until someone asks: a small info button that shows or hides them.
import { iconAction } from './ui';

let shown = 0;

/**
 * A small info button for `credit`, which starts hidden. The caller puts both on the page. `label` is what screen
 * readers say, so it names what the credit is for.
 */
export function creditButton(credit: HTMLElement, label: string) {
  credit.classList.add('credit-line');
  credit.id ||= `credit-${++shown}`;
  credit.hidden = true;
  const button = iconAction('info', label, () => {
    credit.hidden = !credit.hidden;
    button.setAttribute('aria-expanded', String(!credit.hidden));
  }, 'icon-button credit-button', 'Source and licence');
  button.setAttribute('aria-controls', credit.id);
  button.setAttribute('aria-expanded', 'false');
  return button;
}
