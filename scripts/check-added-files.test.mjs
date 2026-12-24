import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const script = resolve('scripts/check-added-files.mjs');

test('refuses large files and build output that the change as a whole adds', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'added-files-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, encoding: 'utf8' });
  const commit = (path, content) => {
    mkdirSync(join(repo, dirname(path)), { recursive: true });
    writeFileSync(join(repo, path), content);
    git('add', '-f', '-A');
    git('commit', '-q', '-m', path);
  };
  const check = () => spawnSync(process.execPath, [script, 'base'], { cwd: repo, encoding: 'utf8' });

  git('init', '-q');
  commit('dist/held.js', 'held on purpose');
  git('tag', 'base');
  commit('dist/held.js', 'changed');
  commit('src/build-places.mjs', 'fine');
  assert.equal(check().status, 0);

  commit('server/target/debug/wayline', 'binary');
  commit('big.bin', Buffer.alloc(5 * 1024 * 1024 + 1));
  commit('dist/removed.js', 'taken out again');
  git('rm', '-q', 'dist/removed.js');
  git('commit', '-q', '-m', 'remove');
  const refused = check();
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /server\/target\/debug\/wayline is build output/);
  assert.doesNotMatch(refused.stderr, /removed\.js/);
  assert.match(refused.stderr, /big\.bin is 5\.0 MB/);

  commit('.github/allowed-files.txt', '# why\nbig.bin\nserver/target/**\n');
  assert.equal(check().status, 0);
});
