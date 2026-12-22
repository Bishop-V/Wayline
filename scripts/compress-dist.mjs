// Writes a Brotli (.br) and a gzip (.gz) copy beside each text file the web app's build made,
// so the server sends them as they are instead of compressing each file for every visitor.
// Map data under maps/ is left alone: it is large, and archives are already compressed.
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = process.argv[2] ?? 'dist';
const text = /\.(html|js|mjs|css|svg|json|webmanifest|txt|xml|map)$/;
// Below this a compressed copy saves less than the extra header costs.
const smallest = 1024;
let files = 0;
let before = 0;
let after = 0;

async function walk(directory) {
  for (const item of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, item.name);
    if (item.isDirectory()) {
      if (path !== join(root, 'maps')) await walk(path);
    } else if (item.isFile() && text.test(item.name)) {
      const data = await readFile(path);
      if (data.length < smallest) continue;
      const br = brotliCompressSync(data, {
        params: {
          [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
          [constants.BROTLI_PARAM_SIZE_HINT]: data.length,
        },
      });
      const gz = gzipSync(data, { level: 9 });
      // A copy that isn't smaller is no use, and the server would send it anyway.
      if (br.length < data.length) await writeFile(`${path}.br`, br);
      if (gz.length < data.length) await writeFile(`${path}.gz`, gz);
      files += 1;
      before += data.length;
      after += br.length;
    }
  }
}

await walk(root);
console.log(`Compressed ${files} files: ${(before / 1024).toFixed(0)} KiB, ${(after / 1024).toFixed(0)} KiB with Brotli.`);
