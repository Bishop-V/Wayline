import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';
import { Window } from 'happy-dom';

let server: ViteDevServer;
let editor: typeof import('../src/hours-editor.ts');
before(async () => {
  server = await createServer({ root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error', server: { middlewareMode: true } });
  editor = await server.ssrLoadModule('/src/hours-editor.ts') as typeof editor;
});
after(async () => { await server?.close(); });

const at = (hours: number, minutes = 0) => hours * 60 + minutes;

test('only hours that close after midnight say "next day"', () => {
  assert.equal(editor.endsNextDay({ start: at(17), end: at(2) }), true);
  assert.equal(editor.endsNextDay({ start: at(9), end: at(17) }), false);
  // Opening and closing at the same time is a mistake the form reports, not an overnight shift.
  assert.equal(editor.endsNextDay({ start: at(9), end: at(9) }), false);
});

test('"Add hours" after an overnight shift suggests hours earlier that day', () => {
  assert.deepEqual(editor.nextRange([{ start: at(17), end: at(2) }]), { start: at(12), end: at(16) });
  assert.deepEqual(editor.nextRange([{ start: at(9), end: at(12) }]), { start: at(13), end: at(17) });
  assert.deepEqual(editor.nextRange([]), { start: at(13), end: at(17) });
  // No room before an overnight shift that starts in the small hours: the usual default.
  assert.deepEqual(editor.nextRange([{ start: at(0, 30), end: at(0, 15) }]), { start: at(9), end: at(17) });
});

// The whole field, as Suggest an edit uses it.
let win: Window | undefined;
async function field(original: string) {
  if (!win) {
    win = new Window({ url: 'https://wayline.test/' });
    for (const key of ['window', 'document', 'localStorage', 'HTMLElement']) {
      Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
    }
  }
  return editor.hoursEditor(original);
}
after(async () => { await win?.happyDOM.close(); });

test('hours read into the day picker write back exactly as they were when nothing changes', async () => {
  for (const value of ['Mo-Fr 09:00-17:00; Sa 10:00-14:00', 'Mo-Su 08:00-12:00,13:00-17:00', 'Fr,Sa 18:00-02:00', '24/7', 'mo-fr 9:00-17:00']) {
    assert.equal((await field(value)).value(), value, value);
  }
});

test('the day picker reads two ranges, overnight hours, 24 hours and closed days', () => {
  const week = editor.parseHours('Mo-Th 09:00-12:00,13:00-17:00; Fr 17:00-02:00; Sa 00:00-24:00')!;
  const [sunday, monday, , , , friday, saturday] = week.days;
  assert.deepEqual(monday, { mode: 'hours', ranges: [{ start: 540, end: 720 }, { start: 780, end: 1020 }] });
  assert.deepEqual(friday, { mode: 'hours', ranges: [{ start: 1020, end: 120 }] });
  assert.deepEqual(saturday, { mode: 'allDay', ranges: [] });
  assert.deepEqual(sunday, { mode: 'closed', ranges: [] });
  assert.equal(editor.formatHours(week), 'Mo-Th 09:00-12:00,13:00-17:00; Fr 17:00-02:00; Sa 00:00-24:00');
});

test('holiday rules are kept after the weekly hours', () => {
  const week = editor.parseHours('Mo-Fr 09:00-17:00; PH off')!;
  assert.deepEqual(week.extras, ['PH off']);
  assert.equal(editor.formatHours(week), 'Mo-Fr 09:00-17:00; PH off');
});

test('hours the picker can\'t show are left as text, unchanged', async () => {
  const detailed = 'Mo-Fr 09:00-17:00; Dec 25 off; "by appointment"';
  assert.equal(editor.parseHours(detailed), undefined);
  const hours = await field(detailed);
  assert.equal(hours.value(), detailed);
  assert.equal(hours.problem(), undefined);
});

test('the form points out a day open with no times, or opening and closing at once', () => {
  const week = editor.parseHours('Mo 09:00-17:00')!;
  week.days[2] = { mode: 'hours', ranges: [] };
  assert.match(editor.hoursProblem(week)!, /Add opening times for Tuesday/);
  week.days[2] = { mode: 'hours', ranges: [{ start: 600, end: 600 }] };
  assert.match(editor.hoursProblem(week)!, /Tuesday opens and closes at the same time/);
});

test('unknown hours stay unknown until someone adds them', async () => {
  assert.equal((await field('')).value(), '');
});

test('hours shared by holidays and a weekday stay as text, so the weekday never shows as closed', () => {
  assert.equal(editor.parseHours('Mo-Sa 09:00-17:00; PH,Su 10:00-16:00'), undefined);
  assert.deepEqual(editor.parseHours('Mo-Sa 09:00-17:00; PH,SH off')?.extras, ['PH,SH off']);
});
