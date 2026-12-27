import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { createServer } from 'vite';
import type { ViteDevServer } from 'vite';

type ShortcutAction = import('../src/keyboard-shortcuts.ts').ShortcutAction;
type KeyboardHost = import('../src/keyboard-handler.ts').KeyboardHost;
let win: Window;
let server: ViteDevServer;
let keyboardHandler: typeof import('../src/keyboard-handler.ts');

before(async () => {
  win = new Window({ url: 'http://localhost/' });
  for (const key of ['window', 'document', 'HTMLElement']) {
    Object.defineProperty(globalThis, key, { value: (win as unknown as Record<string, unknown>)[key], configurable: true, writable: true });
  }
  server = await createServer({
    root: new URL('..', import.meta.url).pathname, configFile: false, appType: 'custom', logLevel: 'error',
    server: { middlewareMode: true, hmr: false, ws: false },
  });
  keyboardHandler = await server.ssrLoadModule('/src/keyboard-handler.ts') as typeof keyboardHandler;
});

after(async () => {
  await server?.close();
  await win?.happyDOM.close();
});

const allShortcuts: readonly ShortcutAction[] = [
  'help', 'search', 'toggle-menu', 'toggle-panel', 'locate', 'share', 'directions',
  'layer-satellite', 'layer-transit', 'layer-biking', 'layer-terrain',
];

function setup(overrides: Partial<KeyboardHost> = {}) {
  const ran: string[] = [];
  const actions = Object.fromEntries(
    allShortcuts.map((name) => [name, () => { ran.push(name); }]),
  ) as Record<ShortcutAction, () => void>;
  let shortcutsClosed = 0;
  let menuClosed = 0;
  let focusedRecent = 0;
  document.body.replaceChildren();
  const handle = keyboardHandler.createKeyboardHandler({
    shortcutsDialogOpen: () => false,
    closeShortcutsDialog: () => { shortcutsClosed += 1; },
    mapMenuOpen: () => false,
    closeMapMenu: () => { menuClosed += 1; },
    isRecentSearchFocused: () => false,
    focusRecentSearchInput: () => { focusedRecent += 1; },
    isInert: () => false,
    canEscape: () => true,
    escapeSteps: [],
    actions,
    ...overrides,
  });
  function press(key: string, init: KeyboardEventInit = {}) {
    const event = new win.KeyboardEvent('keydown', { key, cancelable: true, ...init }) as unknown as KeyboardEvent;
    handle(event);
    return event;
  }
  return {
    press,
    ran,
    shortcutsClosed: () => shortcutsClosed,
    menuClosed: () => menuClosed,
    focusedRecent: () => focusedRecent,
  };
}

test('closes shortcuts dialog on help shortcut and blocks other keys while open', () => {
  const { press, ran, shortcutsClosed } = setup({ shortcutsDialogOpen: () => true });
  assert.equal(press('/').defaultPrevented, false);
  assert.deepEqual(ran, []);
  const help = press('?');
  assert.equal(help.defaultPrevented, true);
  assert.equal(shortcutsClosed(), 1);
});

test('closes map menu on toggle-menu shortcut and blocks other keys while open', () => {
  const { press, ran, menuClosed } = setup({ mapMenuOpen: () => true });
  assert.equal(press('/').defaultPrevented, false);
  assert.deepEqual(ran, []);
  const toggle = press('.');
  assert.equal(toggle.defaultPrevented, true);
  assert.equal(menuClosed(), 1);
});

test('blocks shortcuts and Escape when another dialog is open or panels are inert', () => {
  const escaped: string[] = [];
  const dialog = document.createElement('dialog');
  dialog.setAttribute('open', '');
  const { press, ran } = setup({
    escapeSteps: [() => { escaped.push('first'); return true; }],
  });
  document.body.append(dialog);
  assert.equal(press('Escape').defaultPrevented, false);
  assert.equal(press('/').defaultPrevented, false);
  assert.deepEqual(escaped, []);
  assert.deepEqual(ran, []);

  dialog.remove();
  const inert = setup({
    isInert: () => true,
    escapeSteps: [() => { escaped.push('inert'); return true; }],
  });
  assert.equal(inert.press('Escape').defaultPrevented, false);
  assert.equal(inert.press('/').defaultPrevented, false);
  assert.deepEqual(escaped, []);
});

test('runs Escape steps in priority order and stops at the first handler that returns true', () => {
  const visited: string[] = [];
  const { press } = setup({
    escapeSteps: [
      () => { visited.push('first'); return false; },
      () => { visited.push('second'); return true; },
      () => { visited.push('third'); return true; },
    ],
  });
  const event = press('Escape');
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(visited, ['first', 'second']);
});

test('ignores Escape when canEscape is false', () => {
  let called = false;
  const { press } = setup({
    canEscape: () => false,
    escapeSteps: [() => { called = true; return true; }],
  });
  assert.equal(press('Escape').defaultPrevented, false);
  assert.equal(called, false);
});

test('moves focus to search input when typing a printable key inside recent searches', () => {
  const { press, focusedRecent } = setup({ isRecentSearchFocused: () => true });
  press(' ');
  press('a', { ctrlKey: true });
  assert.equal(focusedRecent(), 0);
  press('c');
  assert.equal(focusedRecent(), 1);
});

test('dispatches matched shortcuts and prevents default', () => {
  const { press, ran } = setup();
  assert.equal(press('/').defaultPrevented, true);
  assert.equal(press(',').defaultPrevented, true);
  assert.equal(press('L', { ctrlKey: true, shiftKey: true }).defaultPrevented, true);
  assert.equal(press('3', { ctrlKey: true, shiftKey: true, code: 'Digit3' }).defaultPrevented, true);
  assert.deepEqual(ran, ['search', 'toggle-panel', 'locate', 'layer-transit']);
});
