// "Report this turn": a public OpenStreetMap note at a turn whose directions were wrong. The form shows the exact note
// while it's written, and nothing is sent until the person presses Send. Turns saved while travelling are listed first,
// and reported or deleted one at a time.
import { button, labelled, noteDialog, notePrivacy, noteThanks, sendNote } from './contribute';
import { osmWebsite } from './osm-api';
import type { Turn } from './turn-reports';
import { deleteSavedTurns, deleteTurn, savedTurns, travelWord, turnNoteText } from './turn-reports';
import { element, externalLink } from './ui';

const spotUrl = ([lon, lat]: Turn['point']) => `${osmWebsite}/?mlat=${lat.toFixed(6)}&mlon=${lon.toFixed(6)}#map=18/${lat.toFixed(6)}/${lon.toFixed(6)}`;

/** Opens the form for a turn. One that was saved leaves the list once its note is sent. */
export function reportTurn(turn: Turn, saved = false) {
  const { modal, body, setStatus } = noteDialog('Report this turn');
  const spot = element('p', 'report-turn-spot');
  spot.append(element('strong', '', turn.instruction), externalLink('See this spot on OpenStreetMap', spotUrl(turn.point)));
  const words = element('textarea');
  words.rows = 3;
  words.maxLength = 1500;
  words.required = true;
  words.placeholder = 'For example: no left turn here.';
  const preview = element('p', 'note-preview');
  const showNote = () => { preview.textContent = turnNoteText(turn, words.value || '…'); };
  words.addEventListener('input', showNote);
  showNote();
  const note = element('div', 'contribute-field');
  note.append(element('span', '', 'The note that will be posted'), preview);
  const send = element('button', 'primary-button', 'Send note');
  send.type = 'submit';
  const row = element('div', 'contribute-actions');
  row.append(send, saved ? button('Back', openSavedTurns, 'text-button') : button('Cancel', () => modal.close(), 'text-button'));
  const form = element('form', 'contribute-form');
  form.append(spot, labelled('What’s wrong with it?', words), note,
    element('p', 'muted', notePrivacy() + ' Your route, start and destination aren’t sent.'),
    element('p', 'muted', 'Say what you saw there yourself, like a sign. Please don’t copy from other maps.'), row);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!words.value.trim()) return;
    sendNote(turn.point, turnNoteText(turn, words.value), send, setStatus, (url) => {
      body.replaceChildren(element('p', '', noteThanks + ' Once one of them fixes the map, routes change with this server’s next map update.'));
      setStatus('', url ? ['View your note', url] : undefined);
      if (!saved) return;
      deleteTurn(turn);
      if (!savedTurns().length) return;
      const more = button('Back to saved turns', openSavedTurns, 'text-button');
      body.append(more);
      more.focus();
    });
  });
  body.replaceChildren(form);
  if (!modal.open) modal.showModal();
  words.focus();
}

/** Lists the turns saved while travelling, to report or delete. */
export function openSavedTurns() {
  const { modal, body, setStatus } = noteDialog('Saved turns');
  const list = element('ul', 'saved-turns');
  const show = () => {
    const turns = savedTurns();
    if (!turns.length) {
      modal.close();
      return;
    }
    list.replaceChildren(...turns.map((turn) => {
      const item = element('li');
      const report = button('Report', () => reportTurn(turn, true), 'text-button');
      report.setAttribute('aria-label', 'Report: ' + turn.instruction);
      const remove = button('Delete', () => {
        deleteTurn(turn);
        show();
        setStatus('Deleted.');
      }, 'text-button');
      remove.setAttribute('aria-label', 'Delete: ' + turn.instruction);
      const words = element('span');
      words.append(element('strong', '', turn.instruction), element('small', 'muted', travelWord(turn.mode).replace(/^./, (first) => first.toUpperCase())));
      item.append(words, report, remove);
      return item;
    }));
    body.replaceChildren(
      element('p', 'muted', 'Kept on this device only. Nothing is sent until you say what was wrong and send it.'), list);
    if (turns.length > 1) {
      body.append(button('Delete all', () => {
        if (!window.confirm('Delete all ' + turns.length + ' saved turns?')) return;
        deleteSavedTurns();
        show();
      }, 'text-button'));
    }
    list.querySelector('button')?.focus();
  };
  if (!modal.open) modal.showModal();
  show();
}
