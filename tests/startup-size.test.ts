import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startupFiles } from '../scripts/startup-size.mjs';

test('startup size counts what the page loads and what those scripts import, not code loaded later', () => {
  const dist = mkdtempSync(join(tmpdir(), 'startup-size-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), [
    '<script type="module" crossorigin src="/wayline/assets/main.js"></script>',
    '<link rel="modulepreload" crossorigin href="./assets/shared.js">',
    '<link rel="stylesheet" href="./assets/main.css">',
    '<link rel="icon" href="./icon.svg">',
  ].join('\n'));
  writeFileSync(join(dist, 'assets/main.js'), 'import{a as b}from"./shared.js";import"./effect.js";export{d}from"./again.js";const c=()=>import("./later.js");');
  writeFileSync(join(dist, 'assets/shared.js'), 'export const a=1;');
  writeFileSync(join(dist, 'assets/effect.js'), 'globalThis.x=1;');
  writeFileSync(join(dist, 'assets/again.js'), 'export const d=1;');
  writeFileSync(join(dist, 'assets/later.js'), 'export default 1;');
  writeFileSync(join(dist, 'assets/main.css'), 'body{margin:0}');
  assert.deepEqual([...startupFiles(dist).keys()].sort(), ['assets/again.js', 'assets/effect.js', 'assets/main.css', 'assets/main.js', 'assets/shared.js']);
});
