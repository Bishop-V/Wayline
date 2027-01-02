import { kindLabel } from './places';
import type { Place } from './places';
import { glyphIcon, poiIcon } from './poi-symbols';
import { resultRow } from './place-results';
import type { Imported } from './saved-import';
import {
  allSavedPlaces, createList, deleteList, editList, emojiIcon, importList, inList, listById, listFileName, listGeoJSON, listGlyph, listIcons,
  listsWith, maxListDescription, maxListName, maxSavedPlaces, movePlace, readSavedLists, removePlace, togglePlace,
} from './saved-lists';
import type { SavedList, SavedLists } from './saved-lists';
import { action, element, iconAction, setControlLabel } from './ui';

/** A read file waiting to be saved, with how many places one file may give. */
type Found = Imported & { most: number };

type Options = {
  /** The lists kept in this browser, and the places saved before lists existed. */
  read(): { stored: unknown; legacy: unknown };
  store(state: SavedLists): boolean;
  /** The Saved panel's own parts. */
  panel: HTMLElement;
  status: HTMLElement;
  /** The line under the panel's heading that says where the lists are kept. */
  note: HTMLElement;
  open(place: Place): void;
  /** Called after any change, to redraw pins and the place page. */
  changed(): void;
  /** Called after a change made here, not one that came from another device. */
  edited?(): void;
  /** How the lists are kept in step with the signed-in account; off when they aren't. */
  syncMode?(): 'server' | 'private' | 'locked' | 'off';
};

export type SavedListsView = ReturnType<typeof savedListsView>;

/** Where the lists are and who can read them, for each way they sync. */
const notes = {
  off: 'Your lists are kept in this browser and aren’t syncing.',
  server: 'Your lists are kept in this browser and sync to your account. Whoever runs this Wayline server could read them. '
    + 'Private sync, in your account settings, stops that.',
  private: 'Your lists are kept in this browser and sync to your account, encrypted with a key only your devices hold, '
    + 'so this server can’t read them.',
  locked: 'Private sync is on, so your lists in this browser aren’t syncing. To sync them, unlock it with your passkey '
    + 'in your account settings.',
};
const syncMode = (options: Options) => options.syncMode?.() ?? 'off';

const placeCount = (count: number) => count === 1 ? '1 place' : count + ' places';
const privateCount = (list: SavedList) => 'Private · ' + placeCount(list.entries.length);

function listBadge(list: Pick<SavedList, 'icon' | 'color'>) {
  const badge = element('span', 'saved-list-badge');
  badge.style.setProperty('--list-color', list.color);
  badge.append(glyphIcon(listGlyph(list.icon)));
  return badge;
}

/**
 * Saved lists in the side panel and the Save picker on place pages. Lists stay in this browser, private, and when
 * an account is signed in its home server keeps a private copy, encrypted on the device, for its other devices.
 */
export function savedListsView(options: Options) {
  const load = () => { const { stored, legacy } = options.read(); return readSavedLists(stored, legacy); };
  let state = load();
  let openList: string | undefined;
  let editing = false;
  /** What a chosen file held, shown until it is saved as a list or turned down. */
  let importing: Found | undefined;
  const saveButtons = new Set<{ place: Place; connected(): boolean; update(): void }>();
  let picker: { close(focus?: boolean): void; update(): void } | undefined;

  function commit(next: SavedLists, notice?: HTMLElement) {
    if (!options.store(next)) {
      const text = 'This browser could not keep the change.';
      if (notice) notice.textContent = text;
      else options.status.textContent = text;
      return false;
    }
    state = next;
    refresh();
    options.edited?.();
    return true;
  }
  function describe() {
    options.note.textContent = notes[syncMode(options)];
  }
  function refresh() {
    describe();
    // Place pages are rebuilt often; buttons no longer on the page are let go.
    for (const button of [...saveButtons]) {
      if (button.connected()) button.update();
      else saveButtons.delete(button);
    }
    if (!options.panel.closest('[hidden]')) renderAroundTyping();
    picker?.update();
    options.changed();
  }

  // Another tab may change the lists; follow it, so a later save doesn't undo that change.
  window.addEventListener('storage', (event) => {
    if (event.key !== null && !event.key.endsWith(':saved-lists')) return;
    state = load();
    refresh();
  });

  function saveButton(place: Place, notice: HTMLElement, compact = false) {
    const button = action('', 'bookmark', () => togglePicker(place, button, notice));
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    const entry = {
      place,
      connected: () => button.isConnected,
      update() {
        const on = listsWith(state, place);
        const label = on.length ? 'Saved' : 'Save';
        button.setAttribute('aria-pressed', String(on.length > 0));
        const description = on.length ? 'Saved in ' + on.map((list) => list.name).join(', ') : 'Save to a list';
        if (compact) setControlLabel(button, label, description);
        else {
          button.lastChild!.textContent = label;
          button.title = description;
        }
      },
    };
    saveButtons.add(entry);
    entry.update();
    return button;
  }

  function togglePicker(place: Place, anchor: HTMLButtonElement, notice: HTMLElement) {
    const wasOpenHere = anchor.getAttribute('aria-expanded') === 'true';
    picker?.close();
    if (!wasOpenHere) picker = openPicker(place, anchor, notice);
  }

  function openPicker(place: Place, anchor: HTMLButtonElement, notice: HTMLElement) {
    const dialog = element('div', 'save-picker');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Save ' + place.name + ' to a list');
    const title = element('h2', 'save-picker-title', 'Save to a list');
    const rows = element('ul', 'save-picker-lists');
    const status = element('p', 'muted save-picker-status');
    status.setAttribute('role', 'status');
    function renderRows() {
      const focused = [...rows.querySelectorAll('input')].indexOf(document.activeElement as HTMLInputElement);
      rows.replaceChildren(...state.lists.map((list) => {
        const row = element('li');
        const label = element('label', 'save-picker-row');
        const box = element('input');
        box.type = 'checkbox';
        box.checked = inList(list, place);
        box.addEventListener('change', () => {
          if (!commit(togglePlace(state, list.id, place), status)) box.checked = !box.checked;
          else status.textContent = (box.checked ? 'Saved to ' : 'Removed from ') + list.name + '.';
          renderRows();
          rows.querySelectorAll('input')[state.lists.findIndex((item) => item.id === list.id)]?.focus();
        });
        const text = element('span', 'save-picker-text');
        text.append(element('strong', '', list.name), element('small', '', privateCount(list)));
        label.append(box, listBadge(list), text);
        row.append(label);
        return row;
      }));
      if (focused >= 0) rows.querySelectorAll('input')[focused]?.focus();
      // A new row or a message makes the picker taller; keep it, and Done, inside the window.
      if (dialog.isConnected) position();
    }
    renderRows();
    const create = element('form', 'save-picker-new');
    const nameInput = element('input');
    nameInput.type = 'text';
    nameInput.maxLength = maxListName;
    nameInput.placeholder = 'New list name';
    nameInput.setAttribute('aria-label', 'New list name');
    const newButton = action('New list', 'plus', () => undefined, 'text-button');
    newButton.type = 'submit';
    create.append(nameInput, newButton);
    create.addEventListener('submit', (event) => {
      event.preventDefault();
      const made = createList(state, nameInput.value);
      if (!made.list) {
        status.textContent = 'Give the list a name.';
        position();
        nameInput.focus();
        return;
      }
      if (!commit(togglePlace(made.state, made.list.id, place), status)) return;
      status.textContent = 'Saved to ' + made.list.name + '.';
      nameInput.value = '';
      renderRows();
      // The new list is at the end, which may be out of sight.
      rows.scrollTop = rows.scrollHeight;
    });
    const done = action('Done', 'check', () => close(true), 'text-button save-picker-done');
    dialog.append(title, rows, create, status, done);
    document.body.append(dialog);
    anchor.setAttribute('aria-expanded', 'true');
    position();
    function position() {
      const box = anchor.getBoundingClientRect();
      const width = dialog.offsetWidth;
      const height = dialog.offsetHeight;
      const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
      const below = box.bottom + 6;
      const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, box.top - height - 6);
      dialog.style.left = left + 'px';
      dialog.style.top = top + 'px';
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close(true);
      }
    };
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!dialog.contains(target) && !anchor.contains(target)) close();
    };
    const onResize = () => position();
    dialog.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onPointer, true);
    window.addEventListener('resize', onResize);
    rows.querySelector('input')?.focus();
    notice.textContent = '';
    function close(focus = false) {
      dialog.remove();
      anchor.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onPointer, true);
      window.removeEventListener('resize', onResize);
      if (picker === handle) picker = undefined;
      if (focus && anchor.isConnected) anchor.focus();
    }
    const handle = { close, update: renderRows };
    return handle;
  }

  /** Redraws the panel after a change, which may come from another device, without losing what someone is typing. */
  function renderAroundTyping() {
    // A file waiting to be saved, or the name being typed for it, stays as it is.
    if (importing && options.panel.querySelector('.saved-import-preview')) return;
    if (editing && openList && listById(state, openList) && options.panel.querySelector('.saved-list-editor')) return;
    const newListName = () => options.panel.querySelector<HTMLInputElement>('.saved-new-list input');
    const typed = newListName();
    const focused = typed && typed === document.activeElement;
    render();
    const next = newListName();
    if (!typed || !next) return;
    next.value = typed.value;
    if (focused) next.focus();
  }

  function render() {
    const list = openList ? listById(state, openList) : undefined;
    if (!list) {
      openList = undefined;
      editing = false;
    }
    describe();
    options.status.textContent = '';
    options.panel.replaceChildren(importing ? importPreview(importing) : list ? (editing ? listEditor(list) : listPage(list)) : overview());
  }

  /** The Import button and the file chooser it opens. */
  function importControl() {
    const picker = element('input');
    picker.type = 'file';
    picker.accept = '.geojson,.json,.csv,.gpx,.kml';
    picker.hidden = true;
    picker.addEventListener('change', () => {
      const file = picker.files?.[0];
      if (file) void chooseFile(file);
    });
    const button = action('Import', 'upload', () => { picker.value = ''; picker.click(); }, 'saved-import');
    return [button, picker];
  }

  async function chooseFile(file: File) {
    // The file readers load when a file is first chosen, so they aren't part of starting up.
    const files = await import('./saved-import').catch(() => undefined);
    if (!files) {
      options.status.textContent = 'Importing couldn’t be loaded. Check your connection and try again.';
      return;
    }
    const { fileErrors, maxImportBytes, readPlacesFile } = files;
    const read = file.size > maxImportBytes ? { error: fileErrors.large }
      : await file.text().then((text) => readPlacesFile(text), () => ({ error: fileErrors.broken }));
    if ('error' in read) {
      options.status.textContent = read.error;
      return;
    }
    importing = { ...read, most: files.maxImportPlaces, name: read.name || file.name.replace(/\.[^.]*$/, '').slice(0, maxListName) };
    editing = false;
    render();
    options.panel.querySelector<HTMLElement>('.saved-import-preview input')?.focus();
  }

  function importPreview(found: Found) {
    const form = element('form', 'saved-list-editor saved-import-preview');
    form.setAttribute('aria-label', 'Import places');
    const count = found.entries.length;
    const summary = [
      placeCount(count) + ' found.',
      found.unplaced && placeCount(found.unplaced) + ' with no position in the file will be skipped; they aren’t looked up.',
      found.repeats && placeCount(found.repeats) + ' listed twice will be saved once.',
      found.dropped && 'Only the first ' + found.most + ' are taken; ' + found.dropped + ' more are left out.',
    ].filter(Boolean).join(' ');
    const name = element('input');
    name.type = 'text';
    name.required = true;
    name.maxLength = maxListName;
    name.value = found.name;
    const label = element('label', 'saved-field');
    label.append(element('span', '', 'List name'), name);
    const close = () => {
      importing = undefined;
      render();
      options.panel.querySelector<HTMLElement>(openList ? '.saved-list-title' : '.saved-import')?.focus();
    };
    const save = action('Save list', 'check', () => undefined, 'emphasis');
    save.type = 'submit';
    save.disabled = !count;
    const buttons = element('div', 'saved-editor-actions');
    buttons.append(save, action('Cancel', 'x', close));
    form.append(element('h2', '', 'Import places'), element('p', 'saved-import-summary', summary), label, buttons);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const made = importList(state, name.value, found.entries);
      if (!made.list) {
        options.status.textContent = name.value.trim()
          ? 'That would be more than ' + maxSavedPlaces.toLocaleString('en') + ' saved places. Delete a list first.'
          : 'Give the list a name.';
        name.focus();
        return;
      }
      const before = openList;
      importing = undefined;
      openList = made.list.id;
      if (!commit(made.state)) {
        // Kept on screen, so another try doesn't need the file again.
        openList = before;
        importing = found;
        return;
      }
      options.panel.querySelector<HTMLElement>('.saved-list-title')?.focus();
    });
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); }
    });
    return form;
  }

  function overview() {
    const section = element('div', 'saved-overview');
    const lists = element('ul', 'saved-lists');
    lists.append(...state.lists.map((list) => {
      const row = element('li', 'saved-list-row');
      const open = resultRow(listBadge(list), list.name, privateCount(list), () => {
        openList = list.id;
        render();
        options.changed();
        options.panel.querySelector<HTMLElement>('.saved-list-title')?.focus();
      });
      const shown = shownToggle(list);
      row.append(open, shown);
      return row;
    }));
    const create = element('form', 'saved-new-list');
    const input = element('input');
    input.type = 'text';
    input.maxLength = maxListName;
    input.placeholder = 'New list name';
    input.setAttribute('aria-label', 'New list name');
    const button = action('New list', 'plus', () => undefined, 'text-button');
    button.type = 'submit';
    create.append(input, button);
    create.addEventListener('submit', (event) => {
      event.preventDefault();
      const made = createList(state, input.value);
      if (!made.list) {
        options.status.textContent = 'Give the list a name.';
        input.focus();
        return;
      }
      openList = made.list.id;
      commit(made.state);
      options.panel.querySelector<HTMLElement>('.saved-list-title')?.focus();
    });
    const tools = element('div', 'saved-list-tools');
    tools.append(...importControl());
    section.append(lists, create, tools);
    return section;
  }

  function shownToggle(list: SavedList) {
    const label = (list.shown ? 'Hide ' : 'Show ') + list.name + ' on the map';
    const button = iconAction(list.shown ? 'eye' : 'eye-off', label, () => {
      commit(editList(state, list.id, { shown: !list.shown }));
      options.panel.querySelector<HTMLElement>(`[data-shown-list="${CSS.escape(list.id)}"]`)?.focus();
    }, 'icon-button saved-shown-toggle');
    button.dataset.shownList = list.id;
    button.setAttribute('aria-pressed', String(list.shown));
    return button;
  }

  function listPage(list: SavedList) {
    const page = element('div', 'saved-list-page');
    const back = action('All lists', 'arrow-left', () => {
      openList = undefined;
      render();
      options.changed();
      options.panel.querySelector<HTMLElement>('.saved-lists .result-row')?.focus();
    }, 'text-button saved-back');
    const heading = element('div', 'saved-list-heading');
    const title = element('h2', 'saved-list-title', list.name);
    title.tabIndex = -1;
    heading.append(listBadge(list), title);
    const meta = element('p', 'muted', privateCount(list) + {
      server: ' · synced to your account', private: ' · synced privately', locked: ' · not syncing', off: ' · not syncing',
    }[syncMode(options)]);
    const tools = element('div', 'saved-list-tools');
    tools.append(
      action('Edit', 'pencil', () => { editing = true; render(); options.panel.querySelector<HTMLElement>('input')?.focus(); }),
      shownToggle(list),
      action('Export', 'download', () => exportList(list)),
    );
    if (!list.starter) {
      tools.append(action('Delete', 'trash-2', () => {
        if (!window.confirm('Delete the list ' + list.name + '? Its places stay on any other lists.')) return;
        openList = undefined;
        commit(deleteList(state, list.id));
        options.panel.querySelector<HTMLElement>('.saved-new-list input')?.focus();
      }));
    }
    page.append(back, heading);
    if (list.description) page.append(element('p', 'saved-list-description', list.description));
    page.append(meta);
    page.append(tools);
    if (!list.entries.length) {
      page.append(element('p', 'muted', 'Use Save on a place to add it here.'));
      return page;
    }
    const places = element('ul', 'saved-places');
    places.append(...list.entries.map(({ place }, index) => {
      const row = element('li', 'saved-place-row');
      const open = resultRow(poiIcon(place), place.name, place.area || kindLabel(place), () => options.open(place));
      const controls = element('span', 'saved-place-controls');
      const move = (step: -1 | 1, glyph: string, label: string) => {
        const button = iconAction(glyph, label + ' ' + place.name, () => {
          commit(movePlace(state, list.id, place, step));
          const buttons = options.panel.querySelectorAll<HTMLButtonElement>(`.saved-place-row [data-move="${step}"]`);
          buttons[Math.max(0, Math.min(buttons.length - 1, index + step))]?.focus();
        }, 'icon-button');
        button.dataset.move = String(step);
        button.disabled = step < 0 ? index === 0 : index === list.entries.length - 1;
        return button;
      };
      controls.append(
        move(-1, 'arrow-up', 'Move up'),
        move(1, 'arrow-down', 'Move down'),
        iconAction('x', 'Remove ' + place.name + ' from ' + list.name, () => {
          commit(removePlace(state, list.id, place));
          options.status.textContent = place.name + ' removed from ' + list.name + '.';
          (options.panel.querySelector<HTMLElement>('.saved-place-row .result-row') ?? options.panel.querySelector<HTMLElement>('.saved-list-title'))?.focus();
        }, 'icon-button'),
      );
      row.append(open, controls);
      return row;
    }));
    page.append(places);
    return page;
  }

  function listEditor(list: SavedList) {
    const form = element('form', 'saved-list-editor');
    form.setAttribute('aria-label', 'Edit ' + list.name);
    const name = element('input');
    name.type = 'text';
    name.required = true;
    name.maxLength = maxListName;
    name.value = list.name;
    const description = element('textarea');
    description.maxLength = maxListDescription;
    description.rows = 3;
    description.value = list.description;
    let chosen = list.icon;
    const icons = element('div', 'saved-icon-choices');
    icons.setAttribute('role', 'radiogroup');
    icons.setAttribute('aria-label', 'Icon');
    const emoji = element('input');
    emoji.type = 'text';
    emoji.maxLength = 16;
    emoji.value = list.icon in listIcons ? '' : list.icon;
    emoji.setAttribute('aria-label', 'Or one emoji');
    emoji.placeholder = 'Or one emoji';
    const choices = Object.keys(listIcons).map((key) => {
      const choice = element('button', 'saved-icon-choice');
      choice.type = 'button';
      choice.setAttribute('role', 'radio');
      choice.setAttribute('aria-label', key.replace(/-/g, ' '));
      choice.dataset.icon = key;
      choice.append(glyphIcon(listGlyph(key)));
      choice.addEventListener('click', () => { chosen = key; emoji.value = ''; mark(); });
      return choice;
    });
    function mark() {
      for (const choice of choices) {
        const on = choice.dataset.icon === chosen;
        choice.setAttribute('aria-checked', String(on));
        choice.tabIndex = on || (!(chosen in listIcons) && choice === choices[0]) ? 0 : -1;
      }
    }
    icons.addEventListener('keydown', (event) => {
      const index = choices.findIndex((choice) => choice === document.activeElement);
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
      if (index < 0 || !step) return;
      event.preventDefault();
      const next = choices[(index + step + choices.length) % choices.length];
      next.click();
      next.focus();
    });
    icons.append(...choices);
    mark();
    emoji.addEventListener('input', () => {
      const value = emojiIcon(emoji.value);
      emoji.setCustomValidity(emoji.value.trim() && !value ? 'Use one emoji, or pick an icon.' : '');
      if (value) { chosen = value; mark(); }
    });
    const field = (text: string, control: HTMLElement) => {
      const label = element('label', 'saved-field');
      label.append(element('span', '', text), control);
      return label;
    };
    const iconField = element('fieldset', 'saved-field');
    iconField.append(element('legend', '', 'Icon'), icons, emoji);
    const buttons = element('div', 'saved-editor-actions');
    const save = action('Save', 'check', () => undefined, 'emphasis');
    save.type = 'submit';
    const cancel = action('Cancel', 'x', () => { editing = false; render(); options.panel.querySelector<HTMLElement>('.saved-list-title')?.focus(); });
    buttons.append(save, cancel);
    form.append(field('Name', name), field('Description', description), iconField, buttons);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      editing = false;
      if (!commit(editList(state, list.id, { name: name.value, description: description.value, icon: chosen }))) editing = true;
      options.panel.querySelector<HTMLElement>('.saved-list-title')?.focus();
    });
    form.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') { event.stopPropagation(); cancel.click(); }
    });
    return form;
  }

  function exportList(list: SavedList) {
    const blob = new Blob([JSON.stringify(listGeoJSON(list), null, 2)], { type: 'application/geo+json' });
    const url = URL.createObjectURL(blob);
    const link = element('a');
    link.href = url;
    link.download = listFileName(list);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return {
    get state() { return state; },
    /** Takes lists that came from the account's other devices. */
    replace(next: SavedLists) {
      if (!options.store(next)) return;
      state = next;
      refresh();
    },
    /** Redraws the panel, as when the lists start or stop syncing. */
    refresh,
    saveButton,
    render,
    closePicker: () => picker?.close(),
    /** Places for the Saved panel's pins: the open list's, or every saved place. */
    panelPlaces() {
      const list = openList ? listById(state, openList) : undefined;
      return list ? list.entries.map((entry) => entry.place) : allSavedPlaces(state);
    },
    allPlaces: () => allSavedPlaces(state),
    isSaved: (place: Place) => listsWith(state, place).length > 0,
  };
}
