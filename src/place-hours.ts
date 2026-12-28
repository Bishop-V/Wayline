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
  // A trailing semicolon, as in `Mo-Fr 09:00-17:00;`, is common in OpenStreetMap and means nothing.
  for (const rule of value.split(/\s*;\s*/).filter(Boolean)) {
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

const holidayNames = { PH: 'Public holidays', SH: 'School holidays' } as const;
type HolidayCode = keyof typeof holidayNames;

/**
 * Takes rules for public and school holidays, such as `PH off` or `PH,Su 10:00-16:00`, out of an opening_hours value.
 * A rule that names holidays beside weekdays counts for both. Returns nothing when a holiday rule can't be read.
 */
export function splitHolidayHours(value: string) {
  const weekly: string[] = [];
  const holidays = new Map<HolidayCode, Period[]>();
  for (const rule of value.trim().split(/\s*;\s*/).filter(Boolean)) {
    const match = /^([A-Z][A-Za-z]*(?:[,-][A-Z][A-Za-z]*)*)\s+(\S.*)$/.exec(rule);
    const days = match?.[1].split(',') ?? [];
    const named = days.filter((day): day is HolidayCode => day in holidayNames);
    if (!named.length) {
      if (/\b[PS]H\b/.test(rule)) return;
      weekly.push(rule);
      continue;
    }
    const periods = parseWeeklyHours('Mo ' + match![2])?.[1];
    if (!periods) return;
    for (const day of named) holidays.set(day, periods);
    const others = days.filter((day) => !(day in holidayNames));
    if (others.length) weekly.push(others.join(',') + ' ' + match![2]);
  }
  return { weekly: weekly.join('; '), holidays };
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

function periodsText(periods: Period[], clock24h: boolean) {
  return mergePeriods([...periods]).map(({ start, end }) => start === 0 && end === dayMinutes
    ? 'Open 24 hours' : `${formatTime(start, clock24h)}–${formatTime(end, clock24h)}`).join(', ') || 'Closed';
}

/** A week's hours a day to a line, starting from today, as on Google Maps. */
function weekSchedule(week: Period[][], today: number, clock24h: boolean) {
  return weekdays.map((_, offset) => {
    const day = (today + offset) % 7;
    return { day: weekdays[day], current: offset === 0, hours: periodsText(week[day], clock24h) };
  });
}

/**
 * The weekly schedule of a place that also has holiday hours, with a line for each kind of holiday at the end.
 * Whether it's open now isn't said, because today may be a holiday. Nothing when there are no holiday hours, when
 * the hours can't be read, or when the place's time zone, and so its day, isn't known.
 */
export function holidaySchedule(value: string, now = new Date(), clock24h = false, timeZone?: string | null) {
  if (timeZone === null) return;
  const current = currentHours(value, now, timeZone);
  if (!current || current.closure) return;
  const split = splitHolidayHours(current.weekly);
  if (!split?.weekly || !split.holidays.size) return;
  const week = parseWeeklyHours(split.weekly === '24/7' ? '00:00-24:00' : split.weekly);
  if (!week) return;
  return [
    ...weekSchedule(week, localWeekTime(now, timeZone).today, clock24h),
    ...[...split.holidays].map(([code, periods]) => ({ day: holidayNames[code] as string, current: false, hours: periodsText(periods, clock24h) })),
  ];
}

function localWeekTime(now: Date, timeZone?: string) {
  const parts = localClock(timeZone).formatToParts(now.getTime());
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value ?? '';
  const today = weekdays.indexOf(part('weekday'));
  const minute = Number(part('hour')) * 60 + Number(part('minute'));
  return { today, minute };
}

const monthCodes = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dates = new Map<string, ReturnType<typeof zonedDateFormat>>();
/** Today's date in the place's clock as a number like 20261217, so dates compare in order. */
function localDate(now: Date, timeZone?: string) {
  const key = timeZone ?? '';
  let format = dates.get(key);
  if (!format) {
    format = zonedDateFormat('en-GB', { year: 'numeric', month: '2-digit', day: '2-digit' }, timeZone);
    dates.set(key, format);
  }
  const parts = format.formatToParts(now.getTime());
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((entry) => entry.type === type)?.value);
  return part('year') * 10000 + part('month') * 100 + part('day');
}

const lastDay = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/**
 * A rule for dates in a given year, such as `2026 Dec 20-2027 Jan 05 off`, `2026 Dec 20-25 off`
 * or `2026 Dec off`. Rules without a year repeat every year and aren't read here.
 */
function datedRule(rule: string) {
  const match = /^(\d{4})\s+([A-Z][a-z]{2})(?:\s+(\d{1,2}))?(?:\s*(-)\s*(?:(\d{4})\s+)?(?:([A-Z][a-z]{2})\s*)?(\d{1,2})?)?\s*:?\s+(\S.*)$/.exec(rule);
  if (!match) return;
  const [, fromYear, fromMonthCode, fromDay, dash, toYearText, toMonthCode, toDay, times] = match;
  const isRange = dash !== undefined;
  const fromMonth = monthCodes.indexOf(fromMonthCode) + 1;
  const toMonth = toMonthCode ? monthCodes.indexOf(toMonthCode) + 1 : fromMonth;
  if (fromMonth < 1 || toMonth < 1) return;
  if (isRange && !toYearText && !toMonthCode && !toDay) return;
  const startYear = +fromYear;
  const start = startYear * 10000 + fromMonth * 100 + (fromDay ? +fromDay : 1);
  let endYear = toYearText ? +toYearText : startYear;
  const endDay = (year: number) => toDay ? +toDay : !isRange && fromDay ? +fromDay : lastDay(year, toMonth);
  let end = endYear * 10000 + toMonth * 100 + endDay(endYear);
  // `2026 Dec 20-Jan 05` runs into the next year.
  if (!toYearText && end < start) {
    endYear += 1;
    end = endYear * 10000 + toMonth * 100 + endDay(endYear);
  }
  if (end < start) return;
  return { start, end, times: times.trim() };
}

/**
 * Reads the parts of an opening_hours value that depend on today's date. `off` or `closed` alone,
 * or a dated `off` rule that covers today and runs over more than a day, means the place is
 * temporarily closed. A dated `off` rule for today alone means it's closed today only. Dated rules
 * that aren't in effect today are dropped, so the weekly hours around them can still be read.
 * Returns nothing when the value has dated hours for today, which aren't read yet.
 */
export function currentHours(value: string, now = new Date(), timeZone?: string) {
  const trimmed = value.trim();
  if (/^(off|closed)$/i.test(trimmed)) return { weekly: '', closure: 'temporary' as const };
  if (!/(^|;)\s*\d{4}\s+[A-Z][a-z]{2}\b/.test(trimmed)) return { weekly: trimmed };
  const today = localDate(now, timeZone);
  const weekly: string[] = [];
  let closure: 'temporary' | 'today' | undefined;
  for (const rule of trimmed.split(/\s*;\s*/)) {
    if (!/^\d{4}\s/.test(rule)) {
      weekly.push(rule);
      continue;
    }
    const dated = datedRule(rule);
    if (!dated) return;
    if (dated.start > today || dated.end < today) continue;
    if (!/^(off|closed)$/i.test(dated.times)) return;
    closure = dated.end > dated.start || closure === 'temporary' ? 'temporary' : 'today';
  }
  return { weekly: weekly.join('; '), closure };
}

/** Whether it never closes in an ordinary week, or undefined when its hours aren't known. */
export function openAllDay(value?: string): boolean | undefined {
  const hours = value?.trim();
  if (!hours) return;
  if (hours === '24/7') return true;
  return parseWeeklyHours(hours)?.every((ranges) => ranges.some(({ start, end }) => start === 0 && end >= dayMinutes));
}

export function openingStatusAt(now = new Date(), timeZone?: string) {
  const { today, minute } = localWeekTime(now, timeZone);
  return (value?: string): boolean | undefined => {
    if (!value?.trim()) return;
    if (value.trim() === '24/7') return true;
    const current = currentHours(value, now, timeZone);
    if (current?.closure) return false;
    const week = current && parseWeeklyHours(current.weekly);
    if (!week) return;
    return week[today].some(({ start, end }) => start <= minute && minute < end)
      || week[(today + 6) % 7].some(({ end }) => minute + dayMinutes < end);
  };
}

/**
 * Open or closed now, with the weekly schedule. The time zone is the place's own; pass null when it
 * isn't known, and no status is given, because "Open" in the wrong clock is worse than none.
 */
export function placeHours(value: string, now = new Date(), clock24h = false, timeZone?: string | null): {
  open: boolean; temporarilyClosed: boolean; transition: string; schedule: { day: string; current: boolean; hours: string }[];
} | undefined {
  const current = currentHours(value, now, timeZone ?? undefined);
  if (!current) return;
  // Closed for now is true in any clock, so it's said even when the place's time zone isn't known.
  // A dated closure then counts only when it covers today in every time zone on Earth, so a date
  // near midnight in the device's clock isn't taken for the place's.
  const temporarilyClosed = timeZone === null
    ? ['Etc/GMT+12', 'Etc/GMT-14'].every((zone) => currentHours(value, now, zone)?.closure === 'temporary')
    : current.closure === 'temporary';
  const week = current.weekly ? parseWeeklyHours(current.weekly) : undefined;
  if (temporarilyClosed && !week) return { open: false, temporarilyClosed, transition: '', schedule: [] };
  if (!week || (timeZone === null && !temporarilyClosed)) return;
  const { today, minute } = localWeekTime(now, timeZone ?? undefined);
  if (current.closure === 'today') week[today] = [];
  const periods: Period[] = [];
  for (let offset = -1; offset <= 7; offset++) {
    for (const { start, end } of week[(today + offset + 7) % 7]) {
      // A day that's closed also closes the end of last night's hours that runs into it.
      const last = offset === -1 && current.closure === 'today' ? Math.min(end, dayMinutes) : end;
      periods.push({ start: start + offset * dayMinutes, end: last + offset * dayMinutes });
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

  const schedule = weekSchedule(week, today, clock24h);
  if (temporarilyClosed) return { open: false, temporarilyClosed, transition: '', schedule };
  return { open, temporarilyClosed, transition, schedule };
}

/** Whether a place is open, as a Wayline server worked it out from the place's hours. */
export type ServerOpenState = { status: 'open' | 'closed' | 'unknown'; changes_at?: string | null; comment?: string | null };

/**
 * Open or closed now, from a Wayline server's answer, for hours too complex for `placeHours` to
 * read, such as public holidays or dated hours. The time it changes is given in the place's own
 * clock, as the server wrote it. Nothing is said when the server can't tell, or when the time it
 * changes has already passed, because the answer is then out of date.
 */
export function serverHoursStatus(state: ServerOpenState, now = new Date(), clock24h = false, timeZone?: string | null): {
  open: boolean; temporarilyClosed: false; transition: string; schedule: [];
} | undefined {
  if (state.status === 'unknown') return;
  const open = state.status === 'open';
  if (!state.changes_at) return { open, temporarilyClosed: false, transition: '', schedule: [] };
  const change = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(state.changes_at);
  const at = Date.parse(state.changes_at);
  if (!change || Number.isNaN(at) || at <= now.getTime()) return;
  const [, year, month, day, hour, minute, zone, sign, offsetHours, offsetMinutes] = change;
  const offset = zone === 'Z' ? 0 : (sign === '-' ? -1 : 1) * (+offsetHours * 60 + +offsetMinutes);
  // Today in the place's clock: from its time zone when known, which stays right across a clock change, or else
  // from the offset the server gave for the change.
  let today: number;
  if (timeZone) {
    const date = localDate(now, timeZone);
    today = Date.UTC(Math.floor(date / 10000), Math.floor(date / 100) % 100 - 1, date % 100);
  } else {
    const local = new Date(now.getTime() + offset * 60_000);
    today = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  }
  const changeDay = Date.UTC(+year, +month - 1, +day);
  const days = Math.round((changeDay - today) / (dayMinutes * 60_000));
  if (days > 7) return { open, temporarilyClosed: false, transition: '', schedule: [] };
  const when = days <= 0 ? '' : days === 1 ? ' tomorrow' : ` ${weekdays[new Date(changeDay).getUTCDay()]}`;
  const transition = `${open ? 'Closes' : 'Opens'} ${formatTime(+hour * 60 + +minute, clock24h)}${when}`;
  return { open, temporarilyClosed: false, transition, schedule: [] };
}
