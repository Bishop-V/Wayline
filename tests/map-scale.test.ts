import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scaleBarStep } from '../src/map-scale.ts';

test('the scale bar snaps to 1, 2 or 5 times a power of ten, like Google Maps', () => {
  assert.equal(scaleBarStep(0.5).label, '20 m');
  assert.equal(scaleBarStep(3).label, '200 m');
  assert.equal(scaleBarStep(150).label, '10 km');
  assert.equal(scaleBarStep(300).label, '20 km');
  assert.equal(scaleBarStep(1500).label, '100 km');
  for (const metresPerPixel of [0.07, 1.5, 3, 42, 150, 999, 1500, 20_000]) {
    const { width, metres } = scaleBarStep(metresPerPixel);
    assert.ok(width <= 80 && width >= 30, `${metresPerPixel}: ${width}`);
    assert.ok([1, 2, 5].includes(+(metres / 10 ** Math.floor(Math.log10(metres))).toPrecision(3)));
  }
});

test('the scale bar also snaps cleanly in imperial feet and miles', () => {
  assert.equal(scaleBarStep(0.5, 80, 'imperial').label, '100 ft');
  assert.equal(scaleBarStep(3, 80, 'imperial').label, '500 ft');
  assert.equal(scaleBarStep(150, 80, 'imperial').label, '5 mi');
  assert.equal(scaleBarStep(1500, 80, 'imperial').label, '50 mi');
  for (const metresPerPixel of [0.07, 1.5, 3, 42, 150, 999, 1500, 20_000]) {
    const { width } = scaleBarStep(metresPerPixel, 80, 'imperial');
    assert.ok(width <= 80 && width >= 25, `${metresPerPixel}: ${width}`);
  }
});
