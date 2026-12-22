// Adds up what a first visit downloads before the web app starts: each script and stylesheet that index.html
// loads or preloads, plus every script those scripts import or re-export directly, gzipped. Fails when the total is over the
// limit in config/startup-size.json, so a big file can't slip into startup unnoticed. Code loaded later with
// import() doesn't count. Run it after a build: node scripts/startup-size.mjs [dist]
import { readFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const staticImport = /(?:^|[;}\n])\s*(?:import|export)\s*(?:[^'"();]*?from\s*)?["'](\.{1,2}\/[^"']+\.js)["']/g;
const pageAsset = /<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+\.(?:js|css))"/g;

/** The files index.html makes the browser fetch before the app starts, relative to the build folder. */
export function startupFiles(dist) {
  const html = readFileSync(join(dist, 'index.html'), 'utf8');
  const queue = [...html.matchAll(pageAsset)].map((match) => fromPage(match[1]));
  const files = new Map();
  while (queue.length) {
    const file = queue.shift();
    if (files.has(file)) continue;
    const contents = readFileSync(join(dist, file));
    files.set(file, gzipSync(contents, { level: 9 }).length);
    if (!file.endsWith('.js')) continue;
    for (const match of contents.toString().matchAll(staticImport)) queue.push(posix.join(posix.dirname(file), match[1]));
  }
  return files;
}

// The page names files from the site's base path, such as /wayline/assets/main.js, and the build keeps them in assets/.
function fromPage(address) {
  const path = new URL(address, 'https://site.invalid/').pathname;
  const assets = path.indexOf('/assets/');
  return assets >= 0 ? path.slice(assets + 1) : path.replace(/^\/+/, '');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const dist = process.argv[2] ?? join(root, 'dist');
  const { gzippedBytes: limit } = JSON.parse(readFileSync(join(root, 'config/startup-size.json'), 'utf8'));
  const files = [...startupFiles(dist)].sort((a, b) => b[1] - a[1]);
  const total = files.reduce((sum, [, size]) => sum + size, 0);
  const kB = (bytes) => (bytes / 1000).toFixed(1) + ' kB';
  const over = total > limit;
  if (over) console.error('The web app downloads ' + kB(total) + ' before it starts, over the ' + kB(limit) + ' limit in config/startup-size.json. Biggest files:');
  else console.log('The web app downloads ' + kB(total) + ' before it starts (limit ' + kB(limit) + '):');
  for (const [file, size] of files.slice(0, over ? 10 : files.length)) (over ? console.error : console.log)('  ' + kB(size).padStart(9) + '  ' + file);
  if (over) {
    console.error('Load anything not needed for the first screen with import(), or raise the limit on purpose.');
    process.exitCode = 1;
  }
}
