import { departureAlerts, departures } from './motis';
import type { Departure } from './motis';
import { kindLabel } from './places';
import type { Place } from './places';
import { element, externalLink, icon, message } from './ui';
import region from '../config/region.json';
import { timeZoneAt } from './region-time';

// The region's own transit agency, from config/region.json. Stations elsewhere get a plain board.
type TransitSettings = {
  feed?: string; agency?: string; operators?: string[]; networks?: string[];
  website?: string; fares?: string; serviceUpdates?: string;
  lightRail?: { network: string; label: string; lines?: Record<string, string> };
};
const transit = ((region as { transit?: TransitSettings }).transit ?? {}) as TransitSettings;
const lightRail = transit.lightRail;

function transitRouteBadge(row: Departure) {
  const badge = element('span', 'transit-route-badge', row.routeShortName);
  const line = row.mode === 'TRAM' ? lightRail?.lines?.[row.routeShortName] : undefined;
  if (line === 'red' || line === 'blue') badge.classList.add('transit-' + line + '-line');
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
  const serviceName = element('strong', '', lightRail && place.network === lightRail.network ? lightRail.label : kindLabel(place));
  const routes = element('div', 'station-routes');
  const serviceInfo = element('div');
  serviceInfo.append(serviceName, routes);
  service.append(icon(lightRail && place.network === lightRail.network ? 'tram-front' : 'bus-front'), serviceInfo);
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
  panel.append(toolbar, alerts, status, list);
  const isRegional = Boolean(transit.agency) && (transit.operators?.includes(place.operator ?? '')
    || transit.networks?.includes(place.network ?? '')
    || Boolean(transit.feed && place.stopIds?.some((id) => id.startsWith(transit.feed + '_'))));
  const showLinks = () => {
    links.hidden = !links.childElementCount;
    updates.hidden = !transit.serviceUpdates;
  };
  links.hidden = updates.hidden = true;
  if (isRegional) showLinks();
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
      const regional = isRegional || rows.some((row) => row.agencyName === transit.agency);
      if (regional) showLinks();
      if (regional && lightRail && rows.length && rows.every((row) => row.mode === 'TRAM')) serviceName.textContent = lightRail.label;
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
      const clock = timeZoneAt(place.point) === region.timeZone ? region.name + ' time · ' : '';
      status.textContent = !rows.length ? 'No upcoming departures for this stop.'
        : clock + (rows.some((row) => row.realTime) ? 'Includes live estimates' : 'Scheduled departures');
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
      if (isRegional || rows.some((row) => row.agencyName === transit.agency)) {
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
