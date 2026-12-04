import { departureAlerts, departures } from './motis';
import type { Departure } from './motis';
import { kindLabel } from './places';
import type { Place } from './places';
import { drawIcons, element, externalLink, icon, message } from './ui';

function transitRouteBadge(row: Departure) {
  const badge = element('span', 'transit-route-badge', row.routeShortName);
  if (row.mode === 'TRAM' && row.routeShortName === '201') badge.classList.add('transit-red-line');
  if (row.mode === 'TRAM' && row.routeShortName === '202') badge.classList.add('transit-blue-line');
  if (row.routeLongName) badge.title = row.routeLongName;
  return badge;
}

export function stationDepartures(
  place: Place,
  routeTime: (start: string, end?: string, className?: string) => HTMLTimeElement,
  beginLoading: () => () => void,
) {
  const stopCodes = element('p', 'station-stop-codes');
  stopCodes.hidden = true;
  const summary = element('section', 'station-summary');
  const service = element('div', 'station-service');
  const serviceName = element('strong', '', place.network === 'CTrain' ? 'CTrain · Light rail' : kindLabel(place));
  const routes = element('div', 'station-routes');
  const serviceInfo = element('div');
  serviceInfo.append(serviceName, routes);
  service.append(icon(place.network === 'CTrain' ? 'tram-front' : 'bus-front'), serviceInfo);
  const links = element('div', 'station-links');
  links.append(externalLink('Calgary Transit', 'https://www.calgarytransit.com/'), externalLink('Fares & passes', 'https://www.calgarytransit.com/fares---passes.html'));
  const panel = element('section', 'departure-board');
  panel.setAttribute('aria-label', 'Departure board');
  const toolbar = element('div', 'departure-toolbar');
  const status = element('p', 'departure-status muted');
  status.setAttribute('role', 'status');
  const updates = externalLink('Service updates', 'https://www.calgarytransit.com/service-updates.html');
  toolbar.append(element('h3', '', 'Departures'), updates);
  const alerts = element('ul', 'departure-alerts');
  alerts.setAttribute('aria-label', 'Service alerts');
  alerts.hidden = true;
  const list = element('ul', 'departure-list');
  list.setAttribute('aria-label', 'Upcoming departures');
  panel.append(toolbar, alerts, status, list);
  const isCalgary = place.operator === 'Calgary Transit' || place.network === 'CTrain' || place.network === 'CT'
    || Boolean(place.stopIds?.some((id) => id.startsWith('calgary_')));
  links.hidden = updates.hidden = !isCalgary;
  let request: Promise<Departure[]> | undefined;
  let boardRequest = 0;

  function load() {
    request ??= departures(place).then((rows) => {
      if (!summary.isConnected) return rows;
      const distinct = new Map(rows.filter((row) => row.routeShortName).map((row) => [row.routeShortName, row]));
      routes.replaceChildren(...[...distinct.values()].map(transitRouteBadge));
      const codes = [...new Set(rows.flatMap(({ place }) => place.stopCode ? [place.stopCode] : []))]
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      if (codes.length) {
        stopCodes.textContent = `Stop ${codes.length === 1 ? 'ID' : 'IDs'} ${codes.join(', ')}`;
        stopCodes.hidden = false;
      }
      if (rows.some((row) => row.agencyName === 'Calgary Transit')) links.hidden = updates.hidden = false;
      if (rows.length && rows.every((row) => row.mode === 'TRAM')) serviceName.textContent = 'CTrain · Light rail';
      return rows;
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
    try {
      const rows = await load();
      if (opened !== boardRequest || !panel.isConnected || panel.hidden) return;
      status.textContent = !rows.length ? 'No upcoming departures for this stop.'
        : rows.some((row) => row.realTime) ? 'Calgary time · Includes live estimates' : 'Calgary time · Scheduled departures';
      list.replaceChildren(...rows.map((row) => {
        const item = element('li', 'departure-row');
        const service = element('div', 'departure-service');
        const mode = row.mode === 'TRAM' ? 'tram-front' : row.mode === 'BUS' ? 'bus-front' : 'train-front';
        service.append(icon(mode));
        if (row.routeShortName) service.append(transitRouteBadge(row));
        service.append(element('span', 'departure-destination', row.headsign || row.routeLongName || row.place.name));
        const cancelled = row.cancelled || row.tripCancelled;
        const date = cancelled ? row.place.scheduledDeparture || row.place.departure : row.place.departure;
        const departureTime = routeTime(date, undefined, 'departure-time');
        const timing = element('div', 'departure-timing');
        timing.append(departureTime);
        if (cancelled || row.realTime) timing.append(element('small', cancelled ? 'hours-closed' : 'hours-open', cancelled ? 'Cancelled' : 'Live'));
        item.append(service, timing);
        return item;
      }));
      drawIcons(panel);
      if (isCalgary || rows.some((row) => row.agencyName === 'Calgary Transit')) {
        void departureAlerts(place, rows).then((notices) => {
          if (!notices.length || opened !== boardRequest || !panel.isConnected || panel.hidden) return;
          alerts.replaceChildren(...notices.map(({ title, description }) => {
            const item = element('li');
            if (description) {
              const details = element('details');
              details.append(element('summary', '', title), element('p', '', description));
              item.append(details);
            } else item.append(element('strong', '', title));
            return item;
          }));
          alerts.hidden = false;
        }).catch(() => {});
      }
    } catch (error) {
      if (opened === boardRequest && panel.isConnected && !panel.hidden) status.textContent = message(error);
    } finally {
      finish();
    }
  }

  const button = element('button', 'station-departure-button');
  button.type = 'button';
  button.append(icon('tram-front'), 'See departure board', icon('chevron-right'));
  summary.append(service, links, button);
  return { stopCodes, summary, panel, button, load, showBoard };
}
