import { spawn } from 'node:child_process';

const dev = spawn('pnpm', ['--parallel', '--filter', './apps/*', 'dev'], {
  stdio: 'inherit',
  detached: process.platform !== 'win32',
});

let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (stopping || !dev.pid) return;
    stopping = true;
    if (process.platform === 'win32') dev.kill(signal);
    else process.kill(-dev.pid, signal);
  });
}

dev.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
dev.on('exit', (code) => {
  process.exitCode = stopping ? 0 : (code ?? 1);
});
