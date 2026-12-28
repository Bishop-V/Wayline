// Builds the street shapes for browsers, server/crates/wayline-streets-wasm, into src/generated/streets.wasm. The web
// app's build runs this. WAYLINE_STREETS_WASM names one that is built already, as in Nix.
import { spawnSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));

export async function buildStreets() {
  let built = process.env.WAYLINE_STREETS_WASM;
  if (!built) {
    const target = 'wasm32-unknown-unknown';
    const { error, status } = spawnSync('cargo',
      ['build', '--quiet', '--locked', '--package', 'wayline-streets-wasm', '--profile', 'browser', '--target', target],
      { cwd: join(root, 'server'), stdio: ['ignore', 'inherit', 'inherit'] });
    if (error || status) throw new Error('Building the web app needs Rust, which rustup installs: https://rustup.rs', { cause: error });
    built = join(process.env.CARGO_TARGET_DIR ?? join(root, 'server', 'target'), target, 'browser', 'wayline_streets_wasm.wasm');
  }
  await mkdir(join(root, 'src', 'generated'), { recursive: true });
  await copyFile(built, join(root, 'src', 'generated', 'streets.wasm'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildStreets();
