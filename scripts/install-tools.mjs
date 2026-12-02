import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { binDir } from './tool-path.mjs';

const platforms = {
  x64: {
    pmtiles: ['x86_64', '3ed7dbf4ec2e6dfe5e25b6f70d1ffc932729f93c86db353bf514dd71010a312f'],
    motis: ['amd64', 'b521bb29c961a3b994ff4dac663778ba64fee7b4cfaf3f2b20ff1d5e1d15e0dc'],
  },
  arm64: {
    pmtiles: ['arm64', 'f8bd47e7ea866863489cad588fbaf2f31f42e5821f7a03f009b3769f05801cb1'],
    motis: ['arm64', '76f41df5bb4db14ccd163dad0a23dd85bebbb9f21a9736834e9b3d4201080f3b'],
  },
};

if (process.platform !== 'linux' || !platforms[process.arch]) {
  throw new Error('Automatic setup supports Linux x64 and arm64. For other platforms, install the PMTiles and MOTIS release binaries listed in the README.');
}
const platform = platforms[process.arch];
const releases = [
  ['pmtiles', 'https://github.com/protomaps/go-pmtiles/releases/download/v1.31.2/go-pmtiles_1.31.2_Linux_' + platform.pmtiles[0] + '.tar.gz', 'pmtiles', platform.pmtiles[1]],
  ['motis', 'https://github.com/motis-project/motis/releases/download/v2.11.4/motis-linux-' + platform.motis[0] + '.tar.bz2', './motis', platform.motis[1]],
];
await mkdir(binDir, { recursive: true });
const temp = await mkdtemp(join(binDir, '.install-'));

try {
  for (const [name, url, entry, checksum] of releases) {
    const target = join(binDir, name);
    if (await stat(target).then((file) => file.isFile(), () => false)) continue;
    const archive = join(temp, name + '.tar');
    const downloaded = spawnSync('curl', ['-fLsS', '--retry', '2', '-o', archive, url], { stdio: 'inherit' });
    if (downloaded.status !== 0) throw new Error('Could not download ' + name);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(archive)) hash.update(chunk);
    if (hash.digest('hex') !== checksum) throw new Error('Unexpected checksum for ' + name);
    const executable = join(temp, name);
    const fd = await open(executable, 'w');
    try {
      const result = spawnSync('tar', ['-xOf', archive, entry], { stdio: ['ignore', fd.fd, 'inherit'] });
      if (result.status !== 0) throw new Error('Could not extract ' + name);
    } finally {
      await fd.close();
    }
    await chmod(executable, 0o755);
    await rename(executable, target);
    console.log('Installed ' + name + ' in .data/tools');
  }
} finally {
  await rm(temp, { force: true, recursive: true });
}
