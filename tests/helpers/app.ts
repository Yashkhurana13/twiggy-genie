import { spawn } from 'node:child_process';
import { setTimeout } from 'node:timers/promises';
import { createRequire } from 'node:module';

export async function startApp(env: Record<string, string> = {}) {
  const port = 30_000 + process.pid % 20_000;
  const url = `http://127.0.0.1:${port}`;
  const require = createRequire(import.meta.url);
  const child = spawn(process.execPath, [require.resolve('next/dist/bin/next'), 'dev', '--hostname', '127.0.0.1', '--port', String(port)], {
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output = (output + chunk).slice(-12000); });
  child.stderr.on('data', (chunk) => { output = (output + chunk).slice(-12000); });
  child.on('error', (error) => { output += error.message; });
  const stop = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.kill('SIGTERM');
    await exited;
  };
  try {
    for (let attempt = 0; attempt < 300; attempt++) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Next.js exited before HTTP was ready:\n${output}`);
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(500) });
        if (response.ok) return { url, stop };
      } catch { /* The server may still be starting. */ }
      await setTimeout(100);
    }
    throw new Error(`Next.js did not become ready:\n${output}`);
  } catch (error) {
    await stop();
    throw error;
  }
}
