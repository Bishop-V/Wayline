import { spawn } from 'node:child_process';
import { routingDirectory, toolPath } from './tool-path.mjs';

const engine = spawn(toolPath('motis', process.env.MOTIS_BIN), ['server'], {
  cwd: routingDirectory(process.argv.includes('--metro-routing')),
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => engine.kill(signal));
engine.once('error', (error) => {
  console.error('Could not start MOTIS. Install the tools and prepare the routing data.', error.message);
  process.exitCode = 1;
});
engine.once('exit', (code) => { process.exitCode = code ?? 0; });
