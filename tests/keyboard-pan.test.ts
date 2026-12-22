import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Window } from 'happy-dom';
import { boundedPan } from '../src/keyboard-pan.ts';

let win: Window;
let keyboardPan: typeof import('../src/keyboard-pan.ts');
before(async () => {
  win = new Window({ url: 'https://wayline.test/' });
  const globals = globalThis as Record<string, unknown>;
  for (const key of ['window', 'document', 'matchMedia', 'HTMLElement', 'KeyboardEvent', 'FocusEvent']) {
    globals[key] = key === 'matchMedia' ? win.matchMedia.bind(win) : (win as unknown as Record<string, unknown>)[key];
  }
  keyboardPan = await import('../src/keyboard-pan.ts');
});
after(async () => { await win.happyDOM.close(); });

type Move = { offset: [number, number]; duration: number; easeOut: boolean };
function surface() {
  const element = win.document.createElement('div');
  element.tabIndex = 0;
  const field = win.document.createElement('input');
  element.append(field);
  win.document.body.append(element);
  const moves: Move[] = [];
  let stops = 0;
  const off = keyboardPan.enableKeyboardPan(element as unknown as HTMLElement, (offset, duration, easeOut) => {
    moves.push({ offset, duration, easeOut });
    return true;
  }, () => { stops++; });
  const key = (type: 'keydown' | 'keyup', name: string, target: EventTarget = element, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(new win.KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...init }) as unknown as Event);
  return { element, field, moves, stops: () => stops, key, off };
}

test('a pan stays inside the area it may move in', () => {
  const northwest = { x: -100, y: -50 };
  const southeast = { x: 900, y: 650 };
  assert.deepEqual(boundedPan([0, 0], 800, 600, northwest, southeast), [0, 0]);
  assert.deepEqual(boundedPan([500, 500], 800, 600, northwest, southeast), [100, 50]);
  assert.deepEqual(boundedPan([-500, -500], 800, 600, northwest, southeast), [-100, -50]);
});

test('holding an arrow key pans that way, and letting go eases to a stop', () => {
  const { moves, key, off } = surface();
  assert.equal(key('keydown', 'ArrowRight'), false, 'the key is used, not passed on');
  assert.ok(moves[0].offset[0] > 0 && moves[0].offset[1] === 0);
  key('keyup', 'ArrowRight');
  const last = moves.at(-1)!;
  assert.ok(last.offset[0] > 0 && last.easeOut);
  off();
});

test('arrow keys pressed while typing in a field are left to the field', () => {
  const { field, moves, key, off } = surface();
  assert.equal(key('keydown', 'ArrowLeft', field), true);
  assert.equal(moves.length, 0);
  off();
});

test('an arrow key with a modifier stops panning instead', () => {
  const { moves, key, stops, off } = surface();
  key('keydown', 'ArrowUp', undefined, { shiftKey: true });
  assert.equal(moves.length, 0);
  assert.ok(stops() > 0);
  off();
});
