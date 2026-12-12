import { zonedDateFormat } from './region-time';

const weekdays = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayCodes = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const clocks = new Map<string, ReturnType<typeof zonedDateFormat>>();
const localClock = (timeZone?: string) => {
  const key = timeZone ?? '';
  let clock = clocks.get(key);
  if (!clock) {
    clock = zonedDateFormat('en-GB', { weekday: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, timeZone);
    clocks.set(key, clock);
  }
  return clock;
};
const dayMinutes = 24 * 60;
type Period = { start: number; end: number };

export function parseWeeklyHours(value: string) {
  const week: Period[][] = weekdays.map(() => []);
  for (const rule of value.split(/\s*;\s*/)) {
    const match = /^(?:([A-Za-z,-]+)\s+)?(off|closed|\d{1,2}:\d{2}.*)$/.exec(rule.trim());
    if (!match) return;
    const [, selector, times] = match;
    const days = [];
    for (const part of (selector ?? 'Su-Sa').split(',')) {
      const range = /^([A-Z][a-z])(?:-([A-Z][a-z]))?$/.exec(part);
      if (!range) return;
      const first = dayCodes.indexOf(range[1]);
      const last = dayCodes.indexOf(range[2] ?? range[1]);
      if (first < 0 || last < 0) return;
      const span = (last - first + 7) % 7;
      for (let offset = 0; offset <= span; offset++) days.push((first + offset) % 7);
    }
    const periods: Period[] = [];
    if (times !== 'off' && times !== 'closed') {
      for (const time of times.split(',')) {
        const range = /^(\d{1,2}):([0-5]\d)\s*-\s*(\d{1,2}):([0-5]\d)$/.exec(time.trim());
        if (!range) return;
        const start = +range[1] * 60 + +range[2];
        const end = +range[3] * 60 + +range[4];
        if (start >= dayMinutes || end >= 2 * dayMinutes || start === end) return;
        periods.push({ start, end: end < start ? end + dayMinutes : end });
      }
    }
    for (const day of days) week[day] = periods;
  }
  return week;
}

function mergePeriods(periods: Period[]) {
  const merged: Period[] = [];
  for (const period of periods.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && period.start <= last.end) last.end = Math.max(last.end, period.end);
    else merged.push({ ...period });
  }
  return merged;
}

export function formatTime(minutes: number, clock24h: boolean) {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  if (clock24h) return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const clock = minute ? `${hour % 12 || 12}:${String(minute).padStart(2, '0')}` : String(hour % 12 || 12);
  return clock + (hour < 12 ? ' a.m.' : ' p.m.');
}

function localWeekTime(now: Date, timeZone?: string) {
  const parts = localClock(timeZone).formatToParts(now.getTime());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  const today = weekdays.indexOf(part('weekday'));
  const minute = Number(part('hour')) * 60 + Number(part('minute'));
  return { today, minute };
}

export function openingStatusAt(now = new Date(), timeZone?: string) {
  const { today, minute } = localWeekTime(now, timeZone);
  return (value?: string): boolean | undefined => {
    if (!value?.trim()) return;
    if (value.trim() === '24/7') return true;
    const week = parseWeeklyHours(value);
    if (!week) return;
    return week[today].some(({ start, end }) => start <= minute && minute < end)
      || week[(today + 6) % 7].some(({ end }) => minute + dayMinutes < end);
  };
}

/**
 * Open or closed now, with the weekly schedule. The time zone is the place's own; pass null when it
 * isn't known, and no status is given, because "Open" in the wrong clock is worse than none.
 */
export function placeHours(value: string, now = new Date(), clock24h = false, timeZone?: string | null) {
  const week = parseWeeklyHours(value);
  if (!week || timeZone === null) return;
  const { today, minute } = localWeekTime(now, timeZone);
  const periods: Period[] = [];
  for (let offset = -1; offset <= 7; offset++) {
    for (const { start, end } of week[(today + offset + 7) % 7]) {
      periods.push({ start: start + offset * dayMinutes, end: end + offset * dayMinutes });
    }
  }
  const next = mergePeriods(periods).find(({ end }) => minute < end);
  const open = next !== undefined && next.start <= minute;
  const change = next && (open ? next.end : next.start);
  let transition = '';
  if (change !== undefined && change <= 7 * dayMinutes + minute) {
    const days = Math.floor(change / dayMinutes);
    const day = days === 0 ? '' : days === 1 ? ' tomorrow' : ` ${weekdays[(today + days) % 7]}`;
    transition = `${open ? 'Closes' : 'Opens'} ${formatTime(change, clock24h)}${day}`;
  }

  // The week starts from today, as on Google Maps.
  const schedule = weekdays.map((_, offset) => {
    const day = (today + offset) % 7;
    return {
      day: weekdays[day],
      current: offset === 0,
      hours: mergePeriods([...week[day]]).map(({ start, end }) => start === 0 && end === dayMinutes
        ? 'Open 24 hours' : `${formatTime(start, clock24h)}–${formatTime(end, clock24h)}`).join(', ') || 'Closed',
    };
  });
  return { open, transition, schedule };
}
