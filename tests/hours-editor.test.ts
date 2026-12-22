import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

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
