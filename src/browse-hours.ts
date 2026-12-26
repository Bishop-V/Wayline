import { placeHours, serverHoursStatus } from './place-hours';
import type { ServerOpenState } from './place-hours';
import { serverOpenState } from './places';
import type { Place } from './places';
import { resolveTimeZoneAt } from './region-time';

type HoursStatus = NonNullable<ReturnType<typeof placeHours>>;

export function renderHoursStatus(label: HTMLElement, { open, temporarilyClosed, transition }: HoursStatus) {
  if (temporarilyClosed) {
    label.replaceChildren(Object.assign(document.createElement('span'), { className: 'hours-closed', textContent: 'Temporarily closed' }));
    return;
  }
  label.replaceChildren(Object.assign(document.createElement('span'), {
    className: open ? 'hours-open' : 'hours-closed',
    textContent: open ? 'Open' : 'Closed',
  }));
  if (transition) label.append(' · ' + transition);
}

export async function browseHoursLabel(
  value: string,
  place: Pick<Place, 'id' | 'osm' | 'point'>,
  rowIndex: number,
  now = new Date(),
  clock24h = false,
) {
  const hours = value.trim();
  if (!hours) return;

  const label = document.createElement('span');
  if (hours === '24/7') {
    label.append(Object.assign(document.createElement('span'), { className: 'hours-open', textContent: 'Open 24 hours' }));
    return label;
  }

  const zone = await resolveTimeZoneAt(place.point);
  const local = placeHours(hours, now, clock24h, zone ?? null);
  if (local) {
    label.dataset.openingStatus = hours;
    label.dataset.hoursZone = zone ?? '-';
    renderHoursStatus(label, local);
    return label;
  }

  if (rowIndex >= 10) return;
  const server = await serverOpenState(place);
  const status = server && serverHoursStatus(server, now, clock24h, zone);
  if (!status) return;

  label.dataset.serverOpeningStatus = JSON.stringify(server satisfies ServerOpenState);
  label.dataset.hoursZone = zone ?? '-';
  renderHoursStatus(label, status);
  return label;
}
