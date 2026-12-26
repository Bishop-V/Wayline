// A day-by-day opening hours picker for "Suggest an edit", in the style of Google Maps,
// that reads and writes OpenStreetMap's opening_hours format.
import { formatTime, parseWeeklyHours } from './place-hours';
import { element, iconAction } from './ui';

export type Range = { start: number; end: number };
export type DayHours = { mode: 'closed' | 'allDay' | 'hours'; ranges: Range[] };
export type WeekHours = { days: DayHours[]; extras: string[] };

const dayMinutes = 24 * 60;
const step = 15;
// Index 0 is Sunday, as in place-hours; the picker lists Monday first.
const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dayCodes = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const mondayFirst = [1, 2, 3, 4, 5, 6, 0];
const defaultRange: Range = { start: 9 * 60, end: 17 * 60 };
const textHint = 'OpenStreetMap format, for example: Mo-Fr 09:00-17:00; Sa 10:00-14:00';

/** Reads opening_hours into one entry per day, or undefined when the picker can't show it faithfully. */
export function parseHours(value: string): WeekHours | undefined {
  const closed = (): DayHours[] => dayNames.map(() => ({ mode: 'closed', ranges: [] }));
  const text = value.trim();
  if (!text) return { days: closed(), extras: [] };
  if (text === '24/7') return { days: dayNames.map(() => ({ mode: 'allDay', ranges: [] })), extras: [] };
  const rules = text.split(/\s*;\s*/).filter(Boolean);
  // Public and school holiday rules are kept as they are, after the weekly hours.
  const extras = rules.filter((rule) => /^(PH|SH)\b/.test(rule));
  // A rule for holidays and weekdays at once, such as `PH,Su 10:00-16:00`, would leave the weekday out of the picker.
  if (extras.some((rule) => /^(PH|SH)(,(PH|SH))*[,-](?!(PH|SH)\b)/.test(rule))) return;
  const weekly = rules.filter((rule) => !extras.includes(rule));
  if (!weekly.length) return { days: closed(), extras };
  const week = parseWeeklyHours(weekly.join('; '));
  if (!week) return;
  const days = week.map((periods): DayHours => {
    if (!periods.length) return { mode: 'closed', ranges: [] };
    if (periods.length === 1 && periods[0].start === 0 && periods[0].end === dayMinutes) return { mode: 'allDay', ranges: [] };
    return { mode: 'hours', ranges: periods.map(({ start, end }) => ({ start, end: end > dayMinutes ? end - dayMinutes : end })) };
  });
  return { days, extras };
}

/** Whether a range closes the next day, as in 17:00–02:00. Opening and closing at the same time is a mistake, not that. */
export const endsNextDay = ({ start, end }: Range) => end < start;

/**
 * The times "Add hours" suggests: an hour after the day's last hours close, or, when those run past midnight, ending
 * an hour before the day's first hours open.
 */
export function nextRange(ranges: readonly Range[]): Range {
  const last = ranges.at(-1);
  if (last && endsNextDay(last)) {
    const end = Math.min(...ranges.map(({ start }) => start)) - 60;
    if (end >= step) return { start: Math.max(0, end - 4 * 60), end };
    return { ...defaultRange };
  }
  const start = Math.min((last?.end ?? 12 * 60) + 60, dayMinutes - step);
  return { start, end: Math.min(start + 4 * 60, dayMinutes) };
}

function clockText(minutes: number) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function dayRule(day: DayHours) {
  if (day.mode === 'closed') return;
  if (day.mode === 'allDay') return '00:00-24:00';
  return [...day.ranges].sort((a, b) => a.start - b.start).map(({ start, end }) => `${clockText(start)}-${clockText(end)}`).join(',');
}

function daySelector(first: number, last: number) {
  const codes = mondayFirst.slice(first, last + 1).map((day) => dayCodes[day]);
  return codes.length > 2 ? `${codes[0]}-${codes.at(-1)}` : codes.join(',');
}

/** Writes the picker's week back as opening_hours, grouping neighbouring days with the same hours. */
export function formatHours({ days, extras }: WeekHours) {
  if (!extras.length && days.every(({ mode }) => mode === 'allDay')) return '24/7';
  const rules: string[] = [];
  let first = 0;
  for (let index = 1; index <= mondayFirst.length; index++) {
    const previous = dayRule(days[mondayFirst[index - 1]]);
    if (index < mondayFirst.length && dayRule(days[mondayFirst[index]]) === previous) continue;
    if (previous) rules.push(`${daySelector(first, index - 1)} ${previous}`);
    first = index;
  }
  return [...rules, ...extras].join('; ');
}

export function hoursProblem({ days }: WeekHours) {
  for (const day of mondayFirst) {
    const { mode, ranges } = days[day];
    if (mode !== 'hours') continue;
    if (!ranges.length) return `Add opening times for ${dayNames[day]}, or mark it closed.`;
    if (ranges.some(({ start, end }) => start === end)) return `${dayNames[day]} opens and closes at the same time.`;
  }
}

function readClock24h() {
  try { return JSON.parse(localStorage.getItem('wayline:clock-24h') ?? 'false') === true; } catch { return false; }
}

function timeLabel(minutes: number, clock24h: boolean) {
  if (minutes === dayMinutes) return clock24h ? '24:00' : 'Midnight';
  return formatTime(minutes, clock24h);
}

function timeSelect(value: number, closing: boolean, label: string, clock24h: boolean, change: (value: number) => void) {
  const select = element('select', 'hours-time');
  select.setAttribute('aria-label', label);
  const times = [];
  for (let minutes = closing ? step : 0; minutes <= (closing ? dayMinutes : dayMinutes - step); minutes += step) times.push(minutes);
  if (!times.includes(value)) times.push(value);
  for (const minutes of times.sort((a, b) => a - b)) {
    const option = element('option', '', timeLabel(minutes, clock24h));
    option.value = String(minutes);
    select.append(option);
  }
  select.value = String(value);
  select.addEventListener('change', () => change(Number(select.value)));
  return select;
}

/** The hours field for the edit form: a picker for each day, with OpenStreetMap text as a fallback. */
export function hoursEditor(original: string) {
  const clock24h = readClock24h();
  const parsed = parseHours(original);
  const initial = parsed && formatHours(parsed);
  let week: WeekHours | undefined = parsed && structuredClone(parsed);
  let textMode = !parsed;
  // Unknown hours stay unknown until someone adds them, so a save never writes every day as closed.
  let unknown = !original.trim();

  const field = element('fieldset', 'contribute-field hours-editor');
  const legend = element('legend', '', 'Opening hours');
  const body = element('div', 'hours-body');
  const text = element('input');
  text.maxLength = 255;
  text.autocomplete = 'off';
  text.value = original;
  text.setAttribute('aria-label', 'Opening hours in OpenStreetMap format');
  field.append(legend, body);

  function dayRow(day: number) {
    const hours = week!.days[day];
    const row = element('div', 'hours-day');
    const name = element('span', 'hours-day-name', dayNames[day]);
    const mode = element('select', 'hours-mode');
    mode.setAttribute('aria-label', dayNames[day]);
    for (const [value, label] of [['closed', 'Closed'], ['allDay', 'Open 24 hours'], ['hours', 'Open']]) {
      const option = element('option', '', label);
      option.value = value;
      mode.append(option);
    }
    mode.value = hours.mode;
    mode.addEventListener('change', () => {
      hours.mode = mode.value as DayHours['mode'];
      if (hours.mode === 'hours' && !hours.ranges.length) {
        // Start from the day before when it has times, as most places keep the same hours all week.
        const before = week!.days[mondayFirst[(mondayFirst.indexOf(day) + 6) % 7]];
        hours.ranges = before.mode === 'hours' && before.ranges.length ? structuredClone(before.ranges) : [{ ...defaultRange }];
      }
      render();
      body.querySelector<HTMLSelectElement>(`[data-day="${day}"] .hours-mode`)?.focus();
    });
    row.dataset.day = String(day);
    row.append(name, mode);
    if (hours.mode === 'hours') {
      const ranges = element('div', 'hours-ranges');
      hours.ranges.forEach((range, index) => {
        const line = element('div', 'hours-range');
        const next = element('small', 'muted hours-next-day', 'next day');
        const update = () => { next.hidden = !endsNextDay(range); };
        line.append(
          timeSelect(range.start, false, `${dayNames[day]} opens`, clock24h, (value) => { range.start = value; update(); }),
          element('span', 'hours-dash', '–'),
          timeSelect(range.end, true, `${dayNames[day]} closes`, clock24h, (value) => { range.end = value; update(); }),
          next,
        );
        update();
        if (hours.ranges.length > 1) {
          line.append(iconAction('x', 'Remove these hours', () => {
            hours.ranges.splice(index, 1);
            render();
          }, 'icon-button hours-remove'));
        }
        ranges.append(line);
      });
      const add = element('button', 'text-button hours-add', 'Add hours');
      add.type = 'button';
      add.addEventListener('click', () => {
        hours.ranges.push(nextRange(hours.ranges));
        // Listed through the day, as they're saved.
        hours.ranges.sort((a, b) => a.start - b.start);
        render();
      });
      ranges.append(add);
      row.append(ranges);
    }
    return row;
  }

  function render() {
    if (unknown) {
      const add = element('button', 'text-button hours-start', 'Add opening hours');
      add.type = 'button';
      add.addEventListener('click', () => {
        unknown = false;
        render();
        body.querySelector<HTMLSelectElement>('.hours-mode')?.focus();
      });
      body.replaceChildren(element('small', 'muted', 'Not known yet.'), add);
    } else if (textMode) {
      const switchBack = element('button', 'text-button', 'Use the day picker');
      switchBack.type = 'button';
      switchBack.addEventListener('click', () => {
        const next = parseHours(text.value);
        if (!next) {
          note.textContent = 'These hours are too detailed for the day picker. You can keep editing them as text.';
          return;
        }
        week = next;
        textMode = false;
        render();
      });
      const note = element('small', 'muted', parsed ? textHint
        : 'These hours are too detailed for the day picker, so they’re shown in OpenStreetMap’s format. ' + textHint);
      body.replaceChildren(text, note, switchBack);
    } else {
      const days = element('div', 'hours-days');
      days.append(...mondayFirst.map(dayRow));
      const asText = element('button', 'text-button', 'Edit as text');
      asText.type = 'button';
      asText.addEventListener('click', () => {
        text.value = currentValue();
        textMode = true;
        render();
      });
      body.replaceChildren(days, asText);
    }
  }

  function currentValue() {
    if (unknown) return original.trim();
    if (textMode || !week) return text.value.trim();
    const value = formatHours(week);
    // Keep the original wording when nothing changed, so an untouched field is never rewritten.
    return value === initial ? original.trim() : value;
  }

  render();
  return {
    element: field,
    value: currentValue,
    problem: () => (textMode || !week ? undefined : hoursProblem(week)),
  };
}
