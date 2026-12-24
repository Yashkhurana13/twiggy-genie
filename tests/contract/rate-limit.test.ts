import { beforeAll, expect, it } from 'vitest';
import { OrderOut, PreviewOut } from '@/core/schemas';
import { contractApp } from '../helpers/app';
import { api, evalToken } from '../helpers/contract';

let url: string;
beforeAll(async () => { url = (await contractApp()).url; });

it('shares exactly 600 requests across REST and MCP for one user', async () => {
  const token = await evalToken(url);
  const initialize = () => fetch(new URL('/mcp', url), {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'budget-contract', version: '1' } } }),
  });
  const first = await initialize();
  expect(first.status).toBe(200);
  await first.text();
  // Bounded concurrency avoids a machine-dependent burst of 600 connections.
  for (let start = 0; start < 599; start += 20) {
    await Promise.all(Array.from({ length: Math.min(20, 599 - start) }, async () => {
      const response = await api(url, token, '/api/me');
      expect(response.status).toBe(200);
      await response.json();
    }));
  }
  for (const response of [await api(url, token, '/api/cart'), await initialize()]) {
    expect(response.status).toBe(429);
    expect(Number(response.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await response.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
  }
  expect((await api(url, await evalToken(url), '/api/me')).status).toBe(200);
});

it('allows five open event streams and reuses a slot after a client leaves', async () => {
  const token = await evalToken(url);
  expect((await api(url, token, '/api/cart/items', 'POST', { dish_id: 'D0001' })).status).toBe(200);
  const preview = PreviewOut.parse(await (await api(url, token, '/api/orders/preview', 'POST')).json());
  const order = OrderOut.parse(await (await api(url, token, '/api/orders', 'POST', { confirmation_id: preview.confirmation_id })).json());
  const controllers = Array.from({ length: 6 }, () => new AbortController());
  const path = `/api/orders/${order.id}/events`;
  try {
    const streams = await Promise.all(controllers.slice(0, 5).map((controller) => api(url, token, path, 'GET', undefined, { signal: controller.signal })));
    for (const response of streams) {
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
    }
    const refused = await api(url, token, path);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    controllers[0].abort();
    // Disconnect cleanup crosses the HTTP server boundary, so wait for its effect.
    const deadline = Date.now() + 5000;
    let replacement: Response;
    do {
      replacement = await api(url, token, path, 'GET', undefined, { signal: controllers[5].signal });
      if (replacement.status !== 429) break;
      await replacement.json();
      await new Promise((resolve) => setTimeout(resolve, 25));
    } while (Date.now() < deadline);
    expect(replacement.status).toBe(200);
    await replacement.body!.cancel();
  } finally {
    for (const controller of controllers) controller.abort();
    expect((await api(url, token, `/api/orders/${order.id}/cancel`, 'POST')).status).toBe(200);
  }
});
