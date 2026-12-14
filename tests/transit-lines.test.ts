import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Departure } from '../src/motis.ts';
import {
  contrastRatio, departureKinds, departurePlatform, groupStationLines, lineColors, platformLabel, serviceKind,
} from '../src/transit-lines.ts';

const row = (fields: Partial<Departure> & { track?: string; scheduledTrack?: string }): Departure => {
  const { track, scheduledTrack, ...rest } = fields;
  return {
    mode: 'BUS', routeShortName: '', headsign: 'Somewhere', realTime: false,
    place: { name: 'Station', departure: '2026-12-14T22:00:00Z', track, scheduledTrack },
    ...rest,
  };
};

test('serviceKind reads the transit mode, then the GTFS route type', () => {
  assert.equal(serviceKind({ mode: 'REGIONAL_RAIL' }), 'rail');
  assert.equal(serviceKind({ mode: 'SUBWAY' }), 'metro');
  assert.equal(serviceKind({ mode: 'TRAM' }), 'light-rail');
  assert.equal(serviceKind({ mode: 'COACH' }), 'bus');
  assert.equal(serviceKind({ mode: 'FERRY' }), 'ferry');
  assert.equal(serviceKind({ mode: 'AERIAL_LIFT' }), 'cable');
  assert.equal(serviceKind({ mode: 'TRANSIT', routeType: 1 }), 'metro');
  assert.equal(serviceKind({ mode: 'TRANSIT', routeType: 1200 }), 'ferry');
  assert.equal(serviceKind({ mode: 'TRANSIT', routeType: 109 }), 'rail');
  assert.equal(serviceKind({ mode: 'TRANSIT' }), 'other');
});

test('lineColors keeps a readable feed text colour and fixes an unreadable one', () => {
  assert.deepEqual(lineColors('0060A9', 'FFFFFF'), { background: '#0060a9', color: '#ffffff' });
  // Yellow with white text is unreadable, so the text turns black.
  assert.deepEqual(lineColors('#FFD700', 'FFFFFF'), { background: '#ffd700', color: '#000000' });
  // No text colour in the feed: whichever of black and white reads better.
  assert.deepEqual(lineColors('1A1A1A'), { background: '#1a1a1a', color: '#ffffff' });
  assert.equal(lineColors(''), undefined);
  assert.equal(lineColors('red'), undefined);
  for (const background of ['FF0000', '00FF00', '808080', 'B52343', '00A0E0']) {
    const colors = lineColors(background, background)!;
    assert.ok(contrastRatio(colors.background, colors.color) >= 4.5, background);
  }
});

test('platformLabel names a bare track and keeps the feed words that already say what it is', () => {
  assert.equal(platformLabel('3'), 'Platform 3');
  assert.equal(platformLabel(' 2A '), 'Platform 2A');
  assert.equal(platformLabel('Bay C'), 'Bay C');
  assert.equal(platformLabel('Voie 4'), 'Voie 4');
  assert.equal(platformLabel(''), undefined);
  assert.equal(platformLabel(undefined), undefined);
});

test('departurePlatform shows the live platform and the one it moved from', () => {
  assert.deepEqual(departurePlatform(row({ track: '4', scheduledTrack: '3' })), { label: 'Platform 4', changedFrom: 'Platform 3' });
  assert.deepEqual(departurePlatform(row({ scheduledTrack: '3' })), { label: 'Platform 3', changedFrom: undefined });
  assert.equal(departurePlatform(row({})), undefined);
});

test('groupStationLines lists each line once under its kind, in station-page order', () => {
  const groups = groupStationLines([
    row({ mode: 'BUS', routeShortName: '10', routeId: 'b10' }),
    row({ mode: 'BUS', routeShortName: '2', routeId: 'b2' }),
    row({ mode: 'BUS', routeShortName: '10', routeId: 'b10' }),
    row({ mode: 'FERRY', routeShortName: '', displayName: 'Harbour ferry', routeId: 'f1' }),
    row({ mode: 'SUBURBAN', routeShortName: 'S1', routeId: 's1', routeColor: '0060A9', routeTextColor: 'FFFFFF' }),
    row({ mode: 'BUS', routeShortName: '' }),
  ]);
  assert.deepEqual(groups.map(({ kind, lines }) => [kind, lines.map(({ name }) => name)]), [
    ['rail', ['S1']],
    ['bus', ['2', '10']],
    ['ferry', ['Harbour ferry']],
  ]);
  assert.deepEqual(groups[0].lines[0].colors, { background: '#0060a9', color: '#ffffff' });
});

test('departureKinds gives one tab per kind in the same order', () => {
  assert.deepEqual(departureKinds([{ mode: 'FERRY' }, { mode: 'BUS' }, { mode: 'RAIL' }, { mode: 'BUS' }]), ['rail', 'bus', 'ferry']);
  assert.deepEqual(departureKinds([{ mode: 'TRAM' }]), ['light-rail']);
});
