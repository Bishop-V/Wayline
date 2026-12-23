// Fails a pull request that adds a file over 5 MB or build output:
//   node scripts/check-added-files.mjs <base commit>
// Every commit is checked, because a merge keeps a file that a later commit removed.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';

const limit = 5 * 1024 * 1024;
const buildOutput = /(^|\/)(target|target-[^/]*|dist|node_modules|build|\.build|\.gradle|\.kotlin|DerivedData|test-results|playwright-report)\//;
const allowList = '.github/allowed-files.txt';

const base = process.argv[2];
if (!base) throw new Error('Usage: node scripts/check-added-files.mjs <base commit>');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const size = (blob) => Number(git('cat-file', '-s', blob));
const allowed = existsSync(allowList)
  ? readFileSync(allowList, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'))
  : [];

// Added and changed files, in the change as a whole and in each of its commits.
const format = ['--raw', '-z', '--no-abbrev', '--no-renames', '--diff-filter=AM'];
const changes = git('diff', ...format, `${base}...HEAD`)
  + git('log', ...format, '--no-merges', '--format=', `${base}..HEAD`);

const problems = new Map();
const fields = changes.split('\0');
for (let i = 0; i + 1 < fields.length; i += 2) {
  const [, mode, before, after, status] = fields[i].replace(/^\n*:/, '').split(' ');
  const path = fields[i + 1];
  if (mode === '160000' || allowed.some((pattern) => matchesGlob(path, pattern))) continue;
  if (status === 'A' && buildOutput.test(path)) problems.set(path, 'is build output');
  else if (size(after) > limit && (status === 'A' || size(before) <= limit)) {
    problems.set(path, `is ${(size(after) / 1024 / 1024).toFixed(1)} MB, over the 5 MB limit`);
  }
}

for (const [path, reason] of problems) console.error(`${path} ${reason}`);
if (problems.size) {
  console.error(`
Take these out of every commit on the branch: removing them in a new commit leaves them in history.
To keep a file on purpose, add its path to ${allowList} in the same pull request and say why.`);
  process.exit(1);
}
console.log('No large files or build output added.');
