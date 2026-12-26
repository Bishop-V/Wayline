import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detailCell, mapDetailFeatures, signalJunctions } from './prepare-map-details.mjs';

const bounds = [-114.62, 50.66, -113.71, 51.39];
const point = (coordinates, tags) => ({ type: 'Feature', geometry: { type: 'Point', coordinates }, properties: tags });

test('signals on each approach of one junction become one traffic light', () => {
  // Four stop lines about 15 m from the centre of a divided-road junction, and a second junction 200 m away.
  const junction = [[-114.1300, 51.0800], [-114.1298, 51.0801], [-114.1302, 51.0801], [-114.1300, 51.0802]];
  const junctions = signalJunctions([...junction, [-114.1272, 51.0800]]);
  assert.equal(junctions.length, 2);
  assert.deepEqual(junctions[0], [-114.13, 51.0801]);
});

test('the overlay keeps junction signals, surface lots and parking aisles inside the coverage', () => {
  const lot = [[[-114.13, 51.08], [-114.129, 51.08], [-114.129, 51.081], [-114.13, 51.081], [-114.13, 51.08]]];
  const aisle = [[-114.1299, 51.0801], [-114.1291, 51.0801]];
  const loop = [[-114.1299, 51.0802], [-114.1291, 51.0802], [-114.1291, 51.0803], [-114.1299, 51.0802]];
  const details = mapDetailFeatures([
    point([-114.13, 51.08], { highway: 'traffic_signals' }),
    point([-114.12, 51.08], { highway: 'traffic_signals', traffic_signals: 'emergency' }),
    point([-120, 49], { highway: 'traffic_signals' }),
    { type: 'Feature', geometry: { type: 'Polygon', coordinates: lot }, properties: { amenity: 'parking', '@type': 'way', '@id': 1 } },
    { type: 'Feature', geometry: { type: 'Polygon', coordinates: lot }, properties: { amenity: 'parking', parking: 'underground', '@type': 'way', '@id': 2 } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: aisle }, properties: { highway: 'service', service: 'parking_aisle', '@type': 'way', '@id': 3 } },
    // Osmium writes a closed aisle twice, as a line and as an area.
    { type: 'Feature', geometry: { type: 'LineString', coordinates: loop }, properties: { highway: 'service', service: 'parking_aisle', '@type': 'way', '@id': 4 } },
    { type: 'Feature', geometry: { type: 'Polygon', coordinates: [loop] }, properties: { highway: 'service', service: 'parking_aisle', '@type': 'way', '@id': 4 } },
    { type: 'Feature', geometry: { type: 'LineString', coordinates: aisle }, properties: { highway: 'service', service: 'driveway', '@type': 'way', '@id': 5 } },
  ], bounds);
  const kinds = details.features.map(({ properties: { detail }, geometry: { type } }) => detail + ':' + type);
  assert.deepEqual(kinds, ['parking:Polygon', 'parking_aisle:LineString', 'parking_aisle:LineString', 'traffic_signals:Point']);
});

test('public restrooms become one point each, mapped as a point or a building', () => {
  const building = [[[-114.13, 51.08], [-114.1298, 51.08], [-114.1298, 51.0802], [-114.13, 51.0802], [-114.13, 51.08]]];
  const details = mapDetailFeatures([
    point([-114.131, 51.081], { amenity: 'toilets' }),
    point([-114.132, 51.081], { amenity: 'toilets', access: 'private' }),
    point([-120, 49], { amenity: 'toilets' }),
    // Osmium writes a closed way twice, as a line and as an area.
    { type: 'Feature', geometry: { type: 'LineString', coordinates: building[0] }, properties: { amenity: 'toilets', '@type': 'way', '@id': 6 } },
    { type: 'Feature', geometry: { type: 'Polygon', coordinates: building }, properties: { amenity: 'toilets', '@type': 'way', '@id': 6 } },
  ], bounds);
  const toilets = details.features.filter(({ properties }) => properties.detail === 'toilets').map(({ geometry }) => geometry.coordinates);
  assert.deepEqual(toilets, [[-114.131, 51.081], [-114.1299, 51.0801]]);
});

test('without a region, the overlay keeps details from any city, sorted into grid cells', () => {
  const london = [-0.1276, 51.5072];
  const seattle = [-122.3321, 47.6062];
  const details = mapDetailFeatures([
    point(london, { highway: 'traffic_signals' }),
    point(seattle, { highway: 'traffic_signals' }),
  ]);
  assert.equal(details.features.length, 2);
  assert.equal(detailCell(london), '-1_206');
  assert.equal(detailCell(seattle), '-490_190');
});

test('station entrances are kept when they have a number or a name', () => {
  const entrance = (tags) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [10, 50] }, properties: tags });
  const { features } = mapDetailFeatures([
    entrance({ railway: 'subway_entrance', ref: 'B4', name: 'North' }),
    entrance({ railway: 'train_station_entrance', name: 'East Gate' }),
    entrance({ railway: 'subway_entrance' }),
  ]);
  assert.deepEqual(features.map(({ properties }) => properties),
    [{ detail: 'station_exit', ref: 'B4' }, { detail: 'station_exit', name: 'East Gate' }]);
});
