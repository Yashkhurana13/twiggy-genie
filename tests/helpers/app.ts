import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { createRequire } from 'node:module';
import { closeSync, openSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export async function startApp(env: Record<string, string> = {}, ownerPid = process.pid) {
  const port = 30_000 + ownerPid % 20_000;
  const url = `http://127.0.0.1:${port}`;
  const require = createRequire(import.meta.url);
  const logPath = join(tmpdir(), `twiggy-contract-${ownerPid}.log`);
  const log = openSync(logPath, 'w');
  const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env },
    stdio: ['ignore', log, log], detached: true,
  });
  closeSync(log);
  let output = '';
  child.on('error', (error) => { output += error.message; });
  const serverPid = child.pid;
  if (serverPid === undefined) throw new Error('Next.js could not start.');
  // Isolated Vitest workers come and go; the runner owns the shared app's lifetime.
  const watcher = spawn(process.execPath, ['-e', `
    const fs = require('node:fs');
    const stop = () => {
      try { process.kill(${serverPid}, 'SIGTERM'); } catch {}
      try { fs.unlinkSync(${JSON.stringify(logPath)}); } catch {}
      process.exit();
    };
    setInterval(() => {
      try { process.kill(${ownerPid}, 0); } catch { stop(); }
      try { process.kill(${serverPid}, 0); } catch { process.exit(); }
    }, 500);
  `], { stdio: 'ignore', detached: true });
  child.unref();
  watcher.unref();
  const stop = async () => {
    watcher.kill('SIGTERM');
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await exited;
  };
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Next.js exited before HTTP was ready:\n${output}${readFileSync(logPath, 'utf8').slice(-12000)}`);
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(500) });
        if (response.ok) return { url, stop };
      } catch { /* The server may still be starting. */ }
      await setTimeout(100);
    }
    throw new Error(`Next.js did not become ready:\n${output}${readFileSync(logPath, 'utf8').slice(-12000)}`);
  } catch (error) {
    await stop();
    throw error;
  }
}

const appKey = Symbol.for('twiggy.contractApp');
type AppProcess = NodeJS.Process & { [appKey]?: ReturnType<typeof startApp> };
export async function contractApp(): Promise<Pick<Awaited<ReturnType<typeof startApp>>, 'url'>> {
  if (process.env.BASE_URL) return { url: process.env.BASE_URL };
  const owner = process as AppProcess;
  return owner[appKey] ??= (async () => {
    const url = `http://127.0.0.1:${30_000 + process.ppid % 20_000}`;
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return { url, stop: async () => {} };
    } catch { /* The first contract file starts the app; later workers reuse it. */ }
    return startApp({}, process.ppid);
  })();
}
