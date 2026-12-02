import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { routingDirectory, toolPath } from './tool-path.mjs';

if (!existsSync('dist/index.html')) throw new Error('Run npm run build before starting Wayline.');

const metro = routingDirectory(true);
const local = routingDirectory(false);
const routingReady = (directory) => existsSync(join(directory, 'data', 'tt.bin'));
const data = routingReady(metro) ? metro : local;
const services = [];
let stopping = false;

function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  process.exitCode = code;
  for (const service of services) service.kill('SIGTERM');
}

function start(command, args, cwd) {
  const child = spawn(command, args, { cwd, stdio: 'inherit' });
  services.push(child);
  child.once('error', (error) => {
    console.error(error.message);
    stop(1);
  });
  child.once('exit', (code) => stop(code ?? 1));
}

if (routingReady(data) && !process.argv.includes('--map-only')) {
  start(toolPath('motis', process.env.MOTIS_BIN), ['server'], data);
}
start(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--host', '127.0.0.1', '--strictPort']);
process.once('SIGINT', () => stop(130));
process.once('SIGTERM', () => stop(143));
