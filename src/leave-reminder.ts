// A calendar file for a trip planned to "arrive by": when to leave, where to, and a link back to the trip. It is made
// on the device, and any calendar can open it. It is fixed once made, so it doesn't follow traffic or delays.
import { element } from './ui';

export type LeaveReminder = {
  /** When to leave and when the trip then arrives, as ISO instants. */
  start: string;
  end: string;
  destination: string;
  /** The arrival time as the app shows it. */
  arrival: string;
  link?: string;
};

export const reminderMinutes = 10;

const stamp = (time: number) => new Date(time).toISOString().replace(/[-:]|\.\d{3}/g, '');
const escape = (value: string) => value.replace(/\r\n?/g, '\n').replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');

/** A content line cut to 75 bytes a row, as the format asks, without splitting a character. */
function fold(line: string) {
  const encoder = new TextEncoder();
  let row = '';
  let bytes = 0;
  const rows: string[] = [];
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (bytes + size > 75) {
      rows.push(row);
      row = ' ';
      bytes = 1;
    }
    row += character;
    bytes += size;
  }
  return [...rows, row].join('\r\n');
}

/** The calendar file's text, or nothing for a trip whose times can't be read. */
export function reminderCalendar({ start, end, destination, arrival, link }: LeaveReminder, now = Date.now()) {
  const [from, to] = [Date.parse(start), Date.parse(end)];
  if (!Number.isFinite(from) || !Number.isFinite(to)) return undefined;
  const title = 'Leave for ' + destination;
  const description = 'Leave now to arrive at ' + arrival.replace(/\.$/, '') + '. This time doesn’t adjust for traffic or delays.'
    + (link ? '\n' + link : '');
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wayline//Leave-by reminder//EN',
    'BEGIN:VEVENT',
    'UID:' + stamp(from) + '-' + Math.random().toString(36).slice(2, 10) + '@wayline',
    'DTSTAMP:' + stamp(now),
    'DTSTART:' + stamp(from),
    'DTEND:' + stamp(Math.max(to, from + 1000)),
    'SUMMARY:' + escape(title),
    'LOCATION:' + escape(destination),
    'DESCRIPTION:' + escape(description),
    ...(link ? ['URL:' + link.replace(/[\r\n]/g, '')] : []),
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + escape(title), // An alert whose time has already passed stays silent in many calendars, so a near trip is told at the start.
    'TRIGGER:-PT' + (from - now > reminderMinutes * 60_000 ? reminderMinutes : 0) + 'M', 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}

export function saveReminder(reminder: LeaveReminder) {
  const text = reminderCalendar(reminder);
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
  const link = element('a');
  link.download = 'wayline-leave-by.ics';
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
