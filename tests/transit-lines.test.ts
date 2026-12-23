import assert from 'node:assert/strict';
import { test } from 'node:test';
import { departureKinds, serviceKindLabels } from '../src/transit-lines.ts';

test('departureKinds lists each kind once, larger services first', () => {
  const kinds = departureKinds([{ kind: 'bus' }, { kind: 'ferry' }, { kind: 'rail' }, { kind: 'bus' }, { kind: 'light-rail' }]);
  assert.deepEqual(kinds, ['rail', 'light-rail', 'bus', 'ferry']);
  assert.deepEqual(kinds.map((kind) => serviceKindLabels[kind].tab), ['Train', 'Light rail', 'Bus', 'Ferry']);
  assert.deepEqual(departureKinds([]), []);
});
