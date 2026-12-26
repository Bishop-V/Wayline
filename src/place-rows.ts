// The rows of facts on a place page: address and coordinates to copy, opening hours that open to the week's schedule,
// the website and phone numbers. Hours show in the place's own time zone and follow the 12- or 24-hour setting.
import { renderHoursStatus } from './browse-hours';
import { holidaySchedule, placeHours, serverHoursStatus } from './place-hours';
import type { ServerOpenState } from './place-hours';
import type { Place, Point } from './places';
import { resolveTimeZoneAt, timeZoneAt } from './region-time';
import { action, element, externalLink, icon } from './ui';

export type PlaceRowsHost = {
  /** Copies text and says so beside the button that asked. */
  copy: (value: string, prompt: string, button: HTMLButtonElement) => void;
  use24h: () => boolean;
  /** What Suggest new hours does under a place's hours, when people can suggest edits to it. */
  suggestHours: (place: Place) => (() => void) | undefined;
  /** The server's word on whether a place is open, for hours too complex to read here. */
  serverOpenState: (place: Place) => Promise<ServerOpenState | undefined>;
};

/** Adds a row with an icon and a label. */
export function addDetailRow(list: HTMLElement, glyph: string, label: string | HTMLElement) {
  const row = element('li', 'detail-info-row');
  const item = typeof label === 'string' ? element('span', '', label) : label;
  row.append(icon(glyph), item);
  list.append(row);
  return row;
}

/** Each number in an OpenStreetMap phone value, written for reading and for copying, North American ones as (403) 555-0100. */
export function* phoneNumbers(value: string) {
  for (const entry of value.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
    const phone = entry.trim();
    if (!phone) continue;
    const match = /^([+\d\s().-]+?)(?:\s*(?:x|ext\.?)\s*(\d+))?(?:\s*"([^"]+)")?$/i.exec(phone);
    if (!match) {
      yield { text: phone, number: phone };
      continue;
    }
    const [, number, extension, description] = match;
    const dial = number.replace(/[^\d+]/g, '');
    const local = /^(?:\+?1)?(\d{3})(\d{3})(\d{4})$/.exec(dial);
    const label = local ? `(${local[1]}) ${local[2]}-${local[3]}` : number.trim();
    const numberToCopy = label + (extension ? ' ext. ' + extension : '');
    const text = numberToCopy + (description ? ' (' + description + ')' : '');
    yield { text, number: numberToCopy };
  }
}

const descriptionSentences = new Intl.Segmenter('en', { granularity: 'sentence' });

/** The first sentence of a description, cut at a word near 125 characters. */
export function descriptionPreview(description: string) {
  const [first] = descriptionSentences.segment(description.replace(/\s+/g, ' '));
  const sentence = first.segment.trim();
  const limit = 125;
  if (sentence.length <= limit) return sentence;
  return sentence.slice(0, limit - 1).replace(/\s+\S*$/, '').trimEnd() + '…';
}

/** The place's clock for opening hours, kept on the element so a clock-format change can redraw it. */
const hoursZone = (point: Point) => timeZoneAt(point) ?? '-';
const zoneFromData = (value = '-') => value === '-' ? null : value;

export function createPlaceRows(host: PlaceRowsHost) {
  /** What Suggest new hours does under a place's hours, kept beside the element so a redraw keeps it. */
  const hoursSuggestions = new WeakMap<HTMLElement, () => void>();
  /** The server's word on whether a place is open, for hours Wayline can't read itself, kept for redraws. */
  const serverHours = new WeakMap<HTMLElement, ServerOpenState>();

  /** Whether a place is open now, as a short label that a clock-format change can redraw, or undefined for unreadable hours. */
  function openingHoursLabel(value: string, point: Point, now = new Date()) {
    const zone = hoursZone(point);
    const status = placeHours(value, now, host.use24h(), zoneFromData(zone));
    if (!status && !(zone === '-' && placeHours(value, now, host.use24h()))) return;
    const label = element('span');
    label.dataset.openingStatus = value;
    label.dataset.hoursZone = zone;
    if (status) renderHoursStatus(label, status);
    else label.hidden = true;
    if (zone === '-') {
      void resolveTimeZoneAt(point).then((resolved) => {
        if (!resolved) return;
        label.dataset.hoursZone = resolved;
        const next = placeHours(value, now, host.use24h(), resolved);
        if (!next) return;
        label.hidden = false;
        renderHoursStatus(label, next);
      });
    }
    return label;
  }

  function addCopyDetailRow(list: HTMLElement, glyph: string, label: string, text: string, value = text) {
    const row = element('li', 'detail-info-row detail-copy-row detail-copy-' + glyph);
    const copy = element('button', 'detail-copy-button');
    copy.type = 'button';
    const prompt = 'Copy ' + label.toLowerCase();
    copy.dataset.tooltip = prompt;
    copy.dataset.tooltipAlign = 'start';
    copy.setAttribute('aria-label', prompt + ': ' + text);
    const copyIcon = element('span', 'detail-copy-icon');
    copyIcon.append(icon('copy'));
    copy.append(icon(glyph), element('span', '', text), copyIcon);
    copy.addEventListener('click', () => host.copy(value, prompt, copy));
    row.append(copy);
    list.append(row);
  }

  function addWebsiteRow(list: HTMLElement, website: URL) {
    const row = element('li', 'detail-info-row detail-copy-row detail-website');
    const link = externalLink('', website.href);
    link.className = 'detail-website-link';
    link.dataset.tooltip = 'Open website';
    link.dataset.tooltipAlign = 'start';
    const outbound = icon('external-link');
    outbound.classList.add('detail-website-outbound');
    link.append(icon('globe'), element('span', '', website.hostname.replace(/^www\./, '')), outbound);
    const copy = action('', 'copy', () => host.copy(website.href, 'Copy website link', copy), 'detail-website-copy');
    copy.setAttribute('aria-label', 'Copy website link');
    copy.dataset.tooltip = 'Copy website link';
    row.append(link, copy);
    list.append(row);
  }

  function addPhoneRows(list: HTMLElement, value: string) {
    for (const { text, number } of phoneNumbers(value)) {
      addCopyDetailRow(list, 'phone', 'Phone number', text, number);
    }
  }

  function scheduleTable(days: { day: string; current: boolean; hours: string }[]) {
    const schedule = element('dl', 'detail-schedule');
    for (const day of days) {
      const row = element('div', day.current ? 'current-day' : '');
      row.append(element('dt', '', day.day), element('dd', '', day.hours));
      schedule.append(row);
    }
    return schedule;
  }

  function renderHoursSchedule(hours: HTMLDetailsElement, value: string) {
    const summary = element('summary');
    const current = placeHours(value, new Date(), host.use24h(), zoneFromData(hours.dataset.hoursZone));
    hours.replaceChildren();
    if (current) {
      const label = element('span');
      renderHoursStatus(label, current);
      summary.append(label);
      hours.append(summary);
      // A place closed for now with no hours to come shows only that it's closed.
      if (current.schedule.length) hours.append(scheduleTable(current.schedule));
    } else {
      // Hours too complex to read here, such as ones for public holidays, still say whether the
      // place is open when the server has worked it out.
      const server = serverHours.get(hours);
      const status = server && serverHoursStatus(server, new Date(), host.use24h(), zoneFromData(hours.dataset.hoursZone));
      const label = element('span');
      if (status) renderHoursStatus(label, status);
      else label.textContent = 'Opening hours';
      summary.append(label);
      const withHolidays = holidaySchedule(value, new Date(), host.use24h(), zoneFromData(hours.dataset.hoursZone));
      const text = value.includes('"') ? value : value.replace(/;\s*/g, '\n');
      hours.append(summary, withHolidays ? scheduleTable(withHolidays) : element('p', '', text));
    }
    const suggest = hoursSuggestions.get(hours);
    if (!current || current.schedule.length || suggest) summary.append(icon('chevron-down'));
    if (suggest) {
      const link = element('button', 'hours-suggest', 'Suggest new hours');
      link.type = 'button';
      link.addEventListener('click', suggest);
      hours.append(link);
    }
  }

  const isTemporarilyClosed = (place: Pick<Place, 'openingHours' | 'point'>) => Boolean(place.openingHours
    && placeHours(place.openingHours, new Date(), host.use24h(), zoneFromData(hoursZone(place.point)))?.temporarilyClosed);

  function syncClosedBanner(kind: HTMLElement, place: Pick<Place, 'openingHours' | 'point'>) {
    const banner = element('p', 'hours-closed detail-closed', 'Temporarily closed');
    const update = () => {
      const closed = isTemporarilyClosed(place);
      if (closed && !banner.isConnected) kind.after(banner);
      else if (!closed && banner.isConnected) banner.remove();
    };
    update();
    if (place.openingHours && !timeZoneAt(place.point)) {
      void resolveTimeZoneAt(place.point).then(() => { if (kind.isConnected) update(); });
    }
  }

  function fetchServerHours(hours: HTMLDetailsElement, value: string, place: Place) {
    if (placeHours(value, new Date(), host.use24h(), zoneFromData(hours.dataset.hoursZone) ?? undefined)) return;
    void host.serverOpenState(place).then((state) => {
      if (!state || !hours.isConnected) return;
      serverHours.set(hours, state);
      renderHoursSchedule(hours, value);
    });
  }

  function watchRowTimeZone(row: HTMLElement, hours: HTMLDetailsElement, value: string, place: Place, wasClosed: boolean) {
    if (hours.dataset.hoursZone !== '-') return;
    void resolveTimeZoneAt(place.point).then((resolved) => {
      if (!resolved || !hours.isConnected) return;
      hours.dataset.hoursZone = resolved;
      renderHoursSchedule(hours, value);
      const closed = isTemporarilyClosed(place);
      row.classList.toggle('detail-closed-row', closed);
      if (closed !== wasClosed) row.firstElementChild?.replaceWith(icon(closed ? 'triangle-alert' : 'clock'));
    });
  }

  function addHoursRow(list: HTMLElement, value: string, place: Place) {
    if (value.trim() === '24/7') {
      addDetailRow(list, 'clock', element('span', 'hours-open', 'Open 24 hours'));
      return;
    }
    const hours = element('details', 'detail-hours');
    hours.dataset.openingHours = value;
    hours.dataset.hoursZone = hoursZone(place.point);
    const suggest = host.suggestHours(place);
    if (suggest) hoursSuggestions.set(hours, suggest);
    renderHoursSchedule(hours, value);
    fetchServerHours(hours, value, place);
    const closed = isTemporarilyClosed(place);
    const row = addDetailRow(list, closed ? 'triangle-alert' : 'clock', hours);
    row.classList.toggle('detail-closed-row', closed);
    watchRowTimeZone(row, hours, value, place, closed);
  }

  /** Writes every opening hours row and status under root again, after the 12- or 24-hour setting changes. */
  function redrawHours(root: ParentNode = document) {
    for (const hours of root.querySelectorAll<HTMLDetailsElement>('details[data-opening-hours]')) {
      renderHoursSchedule(hours, hours.dataset.openingHours!);
    }
    const now = new Date();
    for (const label of root.querySelectorAll<HTMLElement>('[data-opening-status]')) {
      const status = placeHours(label.dataset.openingStatus!, now, host.use24h(), zoneFromData(label.dataset.hoursZone));
      if (status) renderHoursStatus(label, status);
    }
    for (const label of root.querySelectorAll<HTMLElement>('[data-server-opening-status]')) {
      const server = JSON.parse(label.dataset.serverOpeningStatus!) as ServerOpenState;
      const status = serverHoursStatus(server, now, host.use24h(), zoneFromData(label.dataset.hoursZone));
      if (status) renderHoursStatus(label, status);
    }
  }

  return { openingHoursLabel, addCopyDetailRow, addWebsiteRow, addPhoneRows, addHoursRow, isTemporarilyClosed, syncClosedBanner, redrawHours };
}
