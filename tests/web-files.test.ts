import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

test('docs/web-files.md lists every file of the web app, and only files that exist', () => {
  const page = readFileSync(new URL('../docs/web-files.md', import.meta.url), 'utf8');
  const rows = page.split('\n').filter((line) => line.startsWith('| ') && line.includes('`'));
  const listed = rows.flatMap((row) => [...row.split(' | ')[1]!.matchAll(/`([^`]+)`/g)].map((match) => match[1]!));
  const files = readdirSync(new URL('../src/', import.meta.url), { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/')).filter((file) => file.endsWith('.ts') && !file.endsWith('.d.ts'))
    .map((file) => file.slice(0, -3));
  assert.deepEqual(files.filter((file) => !listed.includes(file)), [], 'Add these to the row of their feature in docs/web-files.md');
  assert.deepEqual(listed.filter((file) => !files.includes(file)), [], 'Take these out of docs/web-files.md, or correct their name');
  assert.deepEqual(listed.filter((file, index) => listed.indexOf(file) !== index), [], 'These are listed twice in docs/web-files.md');
});
