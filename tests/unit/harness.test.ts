import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { contractApp } from '../helpers/app';
import * as app from '../helpers/app';

const scripts: Record<string, string> = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).scripts;
vi.mock('node:child_process', async (original) => ({ ...await original<typeof import('node:child_process')>(), spawn: vi.fn() }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('test commands', () => {
  function run(name: string, env: Record<string, string> = {}) {
    expect(scripts[name]).toBeTypeOf('string');
    const bin = mkdtempSync(join(tmpdir(), 'twiggy-test-commands-'));
    try {
      writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\nprintf "pnpm %s\\n" "$*"\nif [ "$1" = build ]; then exit "${TWIGGY_BUILD_STATUS:-0}"; fi\n', { mode: 0o755 });
      writeFileSync(join(bin, 'vitest'), '#!/bin/sh\nprintf "vitest %s\\n" "$*"\n', { mode: 0o755 });
      return spawnSync('/bin/sh', ['-c', scripts[name]], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TWIGGY_URL: '', TWIGGY_BUILD_STATUS: '0', ...env } });
    } finally { rmSync(bin, { recursive: true, force: true }); }
  }

  it('keeps the default test command in the main project without a build', () => {
    const result = run('test');
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('vitest run --project main');
  });

  it('builds before running the local contract project', () => {
    const result = run('test:contract');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['pnpm build', 'vitest run --project contract']);
  });

  it('does not build when testing a supplied TWIGGY_URL', () => {
    const result = run('test:contract', { TWIGGY_URL: 'https://twiggy.example' });
    expect(result.status).toBe(0);
    expect(result.stdout.trim()).toBe('vitest run --project contract');
  });

  it('never runs contracts after a failed build', () => {
    const result = run('test:contract', { TWIGGY_BUILD_STATUS: '7' });
    expect(result.status).toBe(7);
    expect(result.stdout.trim()).toBe('pnpm build');
  });

  it('typechecks again after the check command builds generated route types', () => {
    const result = run('check');
    expect(result.status).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['pnpm typecheck', 'pnpm lint', 'pnpm test', 'pnpm build', 'pnpm typecheck']);
  });
});

it('uses TWIGGY_URL even when Vitest provides its own BASE_URL', async () => {
  vi.stubEnv('BASE_URL', '/');
  vi.stubEnv('TWIGGY_URL', 'https://twiggy.example');
  expect((await contractApp()).url).toBe('https://twiggy.example');
});

it('global setup owns one app and returns its teardown', async () => {
  vi.stubEnv('TWIGGY_URL', undefined);
  let stopped = false;
  vi.spyOn(app, 'startApp').mockResolvedValue({ url: 'http://127.0.0.1:12345', stop: async () => { stopped = true; } });
  const { default: setup } = await import('../helpers/contract-setup');
  const values: Record<string, string> = {};
  const teardown = await setup({ provide: (key, value) => { values[key] = value; } });
  expect(values.twiggyUrl).toBe('http://127.0.0.1:12345');
  expect(stopped).toBe(false);
  expect(teardown).toBeTypeOf('function');
  await teardown?.();
  expect(stopped).toBe(true);
});

it('global setup starts nothing when TWIGGY_URL is provided', async () => {
  vi.stubEnv('TWIGGY_URL', 'https://twiggy.example');
  vi.spyOn(app, 'startApp').mockImplementation(async () => { throw new Error('Must not start an app for a supplied URL.'); });
  const { default: setup } = await import('../helpers/contract-setup');
  const values: Record<string, string> = {};
  const teardown = await setup({ provide: (key, value) => { values[key] = value; } });
  expect(values.twiggyUrl).toBe('https://twiggy.example');
  expect(teardown).toBeUndefined();
});

it('starts on an OS-assigned port, handles split log chunks and stops the child', async () => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), pid: 123, exitCode: null, signalCode: null as NodeJS.Signals | null });
  const kill = vi.fn((signal: NodeJS.Signals) => { child.signalCode = signal; child.emit('exit', null, signal); return true; });
  vi.mocked(spawn).mockReturnValue(Object.assign(child, { kill }) as unknown as ChildProcess);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('ready')));
  const starting = app.startApp();
  child.stdout.write('Local: http://127.0.0.1:3');
  child.stdout.write('215\nReady\n');
  const running = await starting;
  try {
    expect(running.url).toBe('http://127.0.0.1:3215');
    expect(spawn).toHaveBeenCalledWith(process.execPath, expect.arrayContaining(['--port', '0']), expect.not.objectContaining({ detached: true }));
  } finally { await running.stop(); }
  expect(child.signalCode).toBe('SIGTERM');
});
