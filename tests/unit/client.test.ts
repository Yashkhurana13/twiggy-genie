import { afterEach, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ attempts: 0, failCount: 0, queryAttempts: 0, timeout: 0 }));
vi.mock('pg', () => {
  class Pool {
    constructor(options: { connectionTimeoutMillis: number }) { state.timeout = options.connectionTimeoutMillis; }
    on() { return this; }
    async connect() {
      state.attempts++;
      if (state.attempts <= state.failCount) throw new Error('connect failed');
      return { release() {}, query: async () => { state.queryAttempts++; throw new Error('query failed'); } };
    }
  }
  return { default: { Pool }, Pool };
});

import { pool } from '@/db/client';

afterEach(() => { state.attempts = 0; state.failCount = 0; state.queryAttempts = 0; });

it('recovers from one failed connect and configures a 10-second connection timeout', async () => {
  state.failCount = 1;
  const client = await pool.connect();
  expect(client).toHaveProperty('release');
  expect(state.attempts).toBe(2);
  expect(state.timeout).toBe(10000);
});

it('propagates a second connect failure without retrying forever', async () => {
  state.failCount = 2;
  await expect(pool.connect()).rejects.toThrow('connect failed');
  expect(state.attempts).toBe(2);
});

it('does not retry a query that may already have written data', async () => {
  const client = await pool.connect();
  await expect(client.query('insert into orders values (1)')).rejects.toThrow('query failed');
  expect(state.attempts).toBe(1);
  expect(state.queryAttempts).toBe(1);
});
