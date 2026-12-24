import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Window } from 'happy-dom';
import { siteClientId } from '../src/client-ids.ts';

test("the page's own client ids are read as the server writes them", () => {
  const { document } = new Window();
  // As the server's own test expects them, in wayline-server/tests/site.rs.
  document.head.innerHTML = '<meta name="wayline-osm-client-id" content="map-app">';
  const page = document as unknown as Document;
  assert.equal(siteClientId('osm', page), 'map-app');
  assert.equal(siteClientId('wikimedia', page), undefined);
});
