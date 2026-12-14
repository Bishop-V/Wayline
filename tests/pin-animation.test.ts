import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectionMotion } from '../src/pin-animation.ts';

// The selected pin grows in once per selection and shrinks away when the selection moves on, in any city.
const place = (id: string, x: number, y = 100) => ({
  id, x, y, label: { text: id }, place: { name: id, point: [x / 10, y / 10] as [number, number] },
});
const frame = (selectedKey: string | undefined, ...pins: ReturnType<typeof place>[]) =>
  ({ width: 400, height: 300, selectedKey, pins } as unknown as Parameters<ReturnType<typeof selectionMotion>>[0]);

test('a picked place grows in once, then shrinks away when it is let go', () => {
  const motion = selectionMotion();
  assert.deepEqual(motion(frame(undefined, place('a', 50))), {});
  assert.deepEqual(motion(frame('a', place('a', 50))), { enter: { key: 'a', point: [5, 10] } });
  assert.deepEqual(motion(frame('a', place('a', 60))), {}, 'redraws and panning do not replay it');
  assert.deepEqual(motion(frame(undefined, place('a', 60))), { leave: { key: 'a', point: [5, 10] } });
  assert.deepEqual(motion(frame(undefined, place('a', 60))), {});
});

test('picking another place shrinks the old pin and grows the new one together', () => {
  const motion = selectionMotion();
  motion(frame('a', place('a', 50), place('b', 150)));
  assert.deepEqual(motion(frame('b', place('a', 50), place('b', 150))), {
    leave: { key: 'a', point: [5, 10] }, enter: { key: 'b', point: [15, 10] },
  });
});

test('a pin picked off screen grows in when it first comes into view, and only then', () => {
  const motion = selectionMotion();
  assert.deepEqual(motion(frame('a', place('a', -40))), {});
  assert.deepEqual(motion(frame('a', place('a', 120))), { enter: { key: 'a', point: [12, 10] } });
  assert.deepEqual(motion(frame('a', place('a', 900))), {}, 'scrolling it away is not letting it go');
  assert.deepEqual(motion(frame('a', place('a', 120))), {});
});
