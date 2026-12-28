// The line in the directions panel that opens the turns saved while travelling. It shows only while there are any.
import { onSavedTurnsChange, savedTurns } from './turn-reports';
import { action } from './ui';

export function savedTurnsButton() {
  const open = action('', 'flag', () => { void import('./report-turn').then(({ openSavedTurns }) => openSavedTurns()); }, 'text-button saved-turns-open');
  const label = open.appendChild(document.createElement('span'));
  const update = () => {
    const count = savedTurns().length;
    open.hidden = !count;
    label.textContent = count === 1 ? '1 saved turn to report' : count + ' saved turns to report';
  };
  onSavedTurnsChange(update);
  update();
  return open;
}
