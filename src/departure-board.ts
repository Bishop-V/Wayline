import { departures } from './transit';
import type { Departure, DepartureBoard, ServiceKind } from './server-api';
import { departureKinds, serviceKindLabels } from './transit-lines';
import { kindLabel } from './places';
import { transitousCredit } from './route-presentation';
import type { Place } from './places';
import { element, externalLink, icon, message } from './ui';
import region from '../config/region.json';
import { regionClockLabel } from './region';
import type { RenderTime } from './trip-clock';

// The region's own transit agency, from config/region.json. Stations elsewhere get a plain board.
type TransitSettings = {
  feed?: string; agency?: string; operators?: string[]; networks?: string[];
  website?: string; fares?: string; serviceUpdates?: string;
  lightRail?: { network: string; label: string; lines?: Record<string, string> };
};
const transit = ((region as { transit?: TransitSettings }).transit ?? {}) as TransitSettings;
const lightRail = transit.lightRail;

// A line chip in the line's own colour from the feed. The region's named light rail colours are only a
// fallback for feeds that set none.
function transitRouteBadge({ name, longName, colors, kind }: {
  name: string; longName?: string | null; colors?: Departure['colors']; kind: ServiceKind;
}) {
  const badge = element('span', 'transit-route-badge', name);
  if (colors) {
    badge.classList.add('transit-route-colored');
    badge.style.backgroundColor = colors.background;
    badge.style.color = colors.text;
  } else {
    const line = kind === 'light-rail' ? lightRail?.lines?.[name] : undefined;
    if (line === 'red' || line === 'blue') badge.classList.add('transit-' + line + '-line');
  }
  if (longName && longName !== name) badge.title = longName;
  return badge;
}

let boardCount = 0;

export function stationDepartures(
  place: Place,
  routeTime: RenderTime,
  beginLoading: () => () => void,
  /** Shows a departure's route and stops. A departure without a trip can't be picked. */
  pick?: (departure: { route: string; headsign?: string; trip: string }) => void,
) {
  const stopCodes = element('p', 'station-stop-codes');
  stopCodes.hidden = true;
  const summary = element('section', 'station-summary');
  // Until departures load, one row names the station's kind; then one row per kind of service with its lines.
  const service = element('div', 'station-lines');
  const firstKind = element('div', 'station-service');
  const serviceName = element('strong', '', lightRail && place.network === lightRail.network ? lightRail.label : kindLabel(place));
  const serviceInfo = element('div');
  serviceInfo.append(serviceName);
  firstKind.append(icon(lightRail && place.network === lightRail.network ? 'tram-front' : 'bus-front'), serviceInfo);
  service.append(firstKind);
  const links = element('div', 'station-links');
  if (transit.agency && transit.website) links.append(externalLink(transit.agency, transit.website));
  if (transit.fares) links.append(externalLink('Fares & passes', transit.fares));
  const panel = element('section', 'departure-board');
  panel.setAttribute('aria-label', 'Departure board');
  const toolbar = element('div', 'departure-toolbar');
  const status = element('p', 'departure-status muted');
  status.setAttribute('role', 'status');
  const updates = externalLink('Service updates', transit.serviceUpdates ?? '');
  toolbar.append(element('h3', '', 'Departures'), updates);
  const alerts = element('ul', 'departure-alerts');
  alerts.setAttribute('aria-label', 'Service alerts');
  alerts.hidden = true;
  const list = element('ul', 'departure-list');
  list.setAttribute('aria-label', 'Upcoming departures');
  list.id = 'departure-list-' + ++boardCount;
  // One tab per kind of service when more than one stops here. Alerts stay above the tabs.
  const kindTabs = element('div', 'departure-kinds');
  kindTabs.setAttribute('role', 'tablist');
  kindTabs.setAttribute('aria-label', 'Kinds of service');
  kindTabs.hidden = true;
  // Shown when the times came from Transitous, which asks to be credited.
  const credit = transitousCredit('Departures from ');
  credit.hidden = true;
  panel.append(toolbar, alerts, kindTabs, status, list, credit);
  let boardRows: Departure[] = [];
  let selectedKind: ServiceKind | undefined;
  const isRegional = Boolean(transit.agency) && (transit.operators?.includes(place.operator ?? '')
    || transit.networks?.includes(place.network ?? '')
    || Boolean(transit.feed && place.stopIds?.some((id) => id.startsWith(transit.feed + '_'))));
  const showLinks = () => {
    links.hidden = !links.childElementCount;
    updates.hidden = !transit.serviceUpdates;
  };
  links.hidden = updates.hidden = true;
  if (isRegional) showLinks();
  let request: Promise<DepartureBoard> | undefined;
  let boardRequest = 0;

  function load() {
    request ??= departures(place).then((board) => {
      if (!summary.isConnected) return board;
      const rows = board.departures;
      const regionalRows = isRegional || rows.some((row) => row.agency_name === transit.agency);
      if (board.line_groups.length) {
        service.replaceChildren(...board.line_groups.map(({ kind, lines }) => {
          const row = element('div', 'station-service');
          const info = element('div');
          const label = kind === 'light-rail' && regionalRows && lightRail ? lightRail.label : serviceKindLabels[kind].group;
          const chips = element('div', 'station-routes');
          chips.append(...lines.map(({ name, long_name: longName, colors }) => transitRouteBadge({ name, longName, colors, kind })));
          info.append(element('strong', '', label), chips);
          row.append(icon(serviceKindLabels[kind].icon), info);
          return row;
        }));
      }
      const codes = [...new Set(rows.flatMap((row) => row.stop_code ? [row.stop_code] : []))]
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      if (codes.length) {
        stopCodes.textContent = `Stop ${codes.length === 1 ? 'ID' : 'IDs'} ${codes.join(', ')}`;
        stopCodes.hidden = false;
      }
      if (regionalRows) showLinks();
      return board;
    }).finally(() => { request = undefined; });
    return request;
  }

  async function showBoard() {
    const opened = ++boardRequest;
    const finish = beginLoading();
    status.textContent = 'Loading departures…';
    alerts.hidden = true;
    alerts.replaceChildren();
    list.replaceChildren();
    kindTabs.hidden = true;
    credit.hidden = true;
    try {
      const board = await load();
      const { departures: rows, has_real_time: live, alerts: notices = [] } = board;
      if (opened !== boardRequest || !panel.isConnected || panel.hidden) return;
      const zone = regionClockLabel(place.point);
      const clock = zone ? zone + ' · ' : '';
      status.textContent = board.no_timetable ? 'Wayline has no timetable for this stop.'
        : !rows.length ? 'No upcoming departures for this stop.'
        : clock + (live ? 'Includes live estimates' : 'Scheduled departures');
      credit.hidden = board.answered_by !== 'transitous';
      boardRows = rows;
      renderKinds();
      alerts.replaceChildren(...notices.map(({ title, description }) => {
        const item = element('li');
        if (description) {
          const details = element('details');
          details.append(element('summary', '', title), element('p', '', description));
          item.append(details);
        } else item.append(element('strong', '', title));
        return item;
      }));
      alerts.hidden = !notices.length;
    } catch (error) {
      if (opened === boardRequest && panel.isConnected && !panel.hidden) status.textContent = message(error);
    } finally {
      finish();
    }
  }

  function departureRow(row: Departure) {
    const item = element('li', 'departure-row');
    const service = element('div', 'departure-service');
    service.append(icon(serviceKindLabels[row.kind].icon));
    if (row.line_name) service.append(transitRouteBadge({ name: row.line_name, longName: row.route_long_name, colors: row.colors, kind: row.kind }));
    const heading = element('div', 'departure-heading');
    const destination = row.headsign || row.route_long_name || row.stop_name;
    const trip = row.trip_id;
    if (trip && pick) {
      // The button stretches over the whole row.
      const choose = element('button', 'departure-destination departure-choose', destination);
      choose.type = 'button';
      choose.addEventListener('click', () => pick({ route: row.line_name ?? '', headsign: row.headsign || undefined, trip }));
      heading.append(choose);
      item.classList.add('departure-pickable');
    } else heading.append(element('span', 'departure-destination', destination));
    const { platform } = row;
    if (platform) {
      const label = element('small', 'departure-platform', platform.label);
      if (platform.changed_from) {
        label.classList.add('departure-platform-changed');
        label.append(element('span', 'sr-only', ', changed from ' + platform.changed_from));
        label.title = 'Changed from ' + platform.changed_from;
      }
      heading.append(label);
    }
    service.append(heading);
    const cancelled = row.cancelled || row.trip_cancelled;
    const date = cancelled ? row.scheduled_departure || row.departure : row.departure;
    const departureTime = routeTime(date, undefined, 'departure-time', [row.time_zone]);
    const timing = element('div', 'departure-timing');
    timing.append(departureTime);
    if (cancelled || row.real_time) timing.append(element('small', cancelled ? 'hours-closed' : 'hours-open', cancelled ? 'Cancelled' : 'Live'));
    item.append(service, timing);
    return item;
  }

  // The board shows the next few departures; each tab has its own, so a busy kind can't crowd out a rare one.
  const boardLength = 24;

  // Builds the tabs once per load of departures. Choosing a tab only updates them and the list.
  function renderKinds() {
    const kinds = departureKinds(boardRows);
    if (!selectedKind || !kinds.includes(selectedKind)) selectedKind = kinds[0];
    const tabbed = kinds.length > 1;
    kindTabs.hidden = !tabbed;
    kindTabs.replaceChildren(...(tabbed ? kinds : []).map((kind) => {
      const tab = element('button');
      tab.type = 'button';
      tab.setAttribute('role', 'tab');
      tab.dataset.kind = kind;
      tab.id = list.id + '-tab-' + kind;
      tab.setAttribute('aria-controls', list.id);
      tab.append(icon(serviceKindLabels[kind].icon), element('span', '', serviceKindLabels[kind].tab));
      tab.addEventListener('click', () => selectKind(kind));
      return tab;
    }));
    if (tabbed) list.setAttribute('role', 'tabpanel');
    else {
      list.removeAttribute('role');
      list.removeAttribute('aria-labelledby');
    }
    showKind();
  }

  function showKind() {
    for (const tab of kindTabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
      const selected = tab.dataset.kind === selectedKind;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      // The panel is named by the chosen tab, as the place page's tabs do.
      if (selected) list.setAttribute('aria-labelledby', tab.id);
    }
    const shown = kindTabs.hidden ? boardRows : boardRows.filter((row) => row.kind === selectedKind);
    list.replaceChildren(...shown.slice(0, boardLength).map(departureRow));
  }

  function selectKind(kind: ServiceKind) {
    selectedKind = kind;
    showKind();
  }

  kindTabs.addEventListener('keydown', (event) => {
    const kinds = departureKinds(boardRows);
    const index = kinds.indexOf(selectedKind!);
    const last = kinds.length - 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
      : event.key === 'ArrowLeft' ? (index + last) % kinds.length
        : event.key === 'ArrowRight' ? (index + 1) % kinds.length : undefined;
    if (next === undefined || index < 0) return;
    event.preventDefault();
    selectKind(kinds[next]);
    kindTabs.querySelector<HTMLButtonElement>(`[data-kind="${kinds[next]}"]`)?.focus();
  });

  const button = element('button', 'station-departure-button');
  button.type = 'button';
  button.append(icon('tram-front'), 'See departure board', icon('chevron-right'));
  summary.append(service, links, button);
  return { stopCodes, summary, panel, button, load, showBoard };
}
