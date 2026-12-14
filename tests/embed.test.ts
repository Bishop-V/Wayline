import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clampEmbedSize,
  embedIframeHtml,
  embedUrlFromAppUrl,
  fullMapUrlFromEmbedUrl,
  mapHash,
  parseMapHash,
} from '../src/embed-code.ts';

test('mapHash and parseMapHash round-trip view coordinates and validate bounds', () => {
  const hash = mapHash([2.17403, 41.40338], 15.25);
  assert.equal(hash, 'map=15.25/41.40338/2.17403');
  const parsed = parseMapHash('#' + hash);
  assert.deepEqual(parsed, { zoom: 15.25, center: [2.17403, 41.40338] });
  assert.equal(parseMapHash('#map=12/95/0'), undefined);
  assert.equal(parseMapHash('#pin=51.045,-114.057'), undefined);
});

test('embedUrlFromAppUrl and fullMapUrlFromEmbedUrl convert place, view, and route links cleanly', () => {
  const placeLink = 'https://example.org/wayline/#pin=51.045000,-114.057000&place=node%2F123';
  const embedPlace = embedUrlFromAppUrl(placeLink);
  assert.equal(embedPlace, 'https://example.org/wayline/embed.html#pin=51.045000,-114.057000&place=node%2F123');
  assert.equal(fullMapUrlFromEmbedUrl(embedPlace), 'https://example.org/wayline/#pin=51.045000,-114.057000&place=node%2F123');

  const routeLink = 'https://example.org/wayline/index.html#stop=48.8566,2.3522&stop=48.8584,2.2945&mode=walk';
  assert.equal(
    embedUrlFromAppUrl(routeLink),
    'https://example.org/wayline/embed.html#stop=48.8566,2.3522&stop=48.8584,2.2945&mode=walk',
  );
});

test('embedIframeHtml clamps dimensions to at least 200 px and escapes attributes', () => {
  assert.equal(clampEmbedSize(120, 600), 200);
  assert.equal(clampEmbedSize(5000, 600), 4096);
  const html = embedIframeHtml('https://example.org/embed.html#map=14/35.68/139.76', {
    width: 150,
    height: 180,
    title: 'Tokyo "Station" <Map>',
  });
  assert.ok(html.includes('width="200"'));
  assert.ok(html.includes('height="200"'));
  assert.ok(html.includes('allowfullscreen'));
  assert.ok(html.includes('loading="lazy"'));
  assert.ok(html.includes('title="Tokyo &quot;Station&quot; &lt;Map&gt;"'));
});
