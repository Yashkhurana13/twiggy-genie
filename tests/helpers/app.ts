import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { createRequire } from 'node:module';

declare module 'vitest' {
  export interface ProvidedContext { twiggyUrl: string }
}

export async function startApp() {
  const require = createRequire(import.meta.url);
  const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'start', '--hostname', '127.0.0.1', '--port', '0'], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  let url: string | undefined;
  let startupError: Error | undefined;
  child.stdout.on('data', (chunk) => {
    output = (output + chunk).slice(-12000);
    const end = output.lastIndexOf('\n');
    if (end !== -1) url ??= output.slice(0, end).match(/http:\/\/127\.0\.0\.1:[1-9]\d*/)?.[0];
  });
  child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-12000); });
  child.on('error', (error) => { startupError = error; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    const timeout = globalThis.setTimeout(() => { child.kill('SIGKILL'); }, 5000);
    timeout.unref();
    child.kill('SIGTERM');
    try { await exited; }
    finally { clearTimeout(timeout); }
  };
  try {
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (startupError) throw startupError;
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Next.js exited before HTTP was ready:\n${output}`);
      if (url) {
        try {
          if ((await fetch(url, { signal: AbortSignal.timeout(500) })).ok) return { url, stop };
        } catch { /* Next.js may still be starting. */ }
      }
      await setTimeout(100);
    }
    throw new Error(`Next.js did not become ready:\n${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
}

export async function contractApp(): Promise<{ url: string }> {
  const { inject } = await import('vitest');
  const url = process.env.TWIGGY_URL || inject('twiggyUrl');
  if (!url) throw new Error('Run contract tests through pnpm test:contract.');
  return { url };
}
