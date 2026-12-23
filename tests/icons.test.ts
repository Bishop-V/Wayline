import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import test from 'node:test';

// An icon that isn't in the list in src/ui.ts draws nothing, with no error, so a missing one is easy to overlook.
test('every icon the web app asks for by name is in its icon list', () => {
  const ui = readFileSync('src/ui.ts', 'utf8');
  const list = ui.slice(ui.indexOf('const icons = {'), ui.indexOf('};', ui.indexOf('const icons = {')));
  const known = new Set([...list.matchAll(/[A-Z][A-Za-z0-9]*/g)].map(([name]) => name.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase()));
  assert.ok(known.has('map-pin'));
  const missing = new Set<string>();
  for (const file of [...globSync('src/**/*.ts'), 'index.html', 'embed.html']) {
    const text = readFileSync(file, 'utf8');
    for (const [, name] of text.matchAll(/(?:\bicon\(|\biconAction\(|\baction\((?:'[^'\n]*'|[\w.]+), |data-lucide=)["']([a-z0-9-]+)["']/g)) {
      if (!known.has(name)) missing.add(`${name} (${file})`);
    }
  }
  assert.deepEqual([...missing], []);
});
