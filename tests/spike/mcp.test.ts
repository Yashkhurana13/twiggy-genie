import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { startApp } from '../helpers/app';

const token = randomBytes(32).toString('hex');
let app: Awaited<ReturnType<typeof startApp>>;
beforeAll(async () => { app = await startApp({ MCP_SPIKE_TOKEN: token }); });
afterAll(async () => { await app?.stop(); });

it('serves initialize, tools/list and structured tools/call over HTTP with per-request auth and JSON', async () => {
  const exchanges: { method?: string; status: number; contentType: string | null; session: string | null }[] = [];
  const client = new Client({ name: 'foundation-spike', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL('/mcp', app.url), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: async (input, init) => {
      const response = await fetch(input, init);
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : {};
      exchanges.push({ method: body.method, status: response.status, contentType: response.headers.get('content-type'), session: response.headers.get('mcp-session-id') });
      return response;
    },
  });
  try {
    await client.connect(transport);
    expect(client.getServerVersion()?.name).toBe('twiggy-foundation-spike');
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);
    expect(tools[0]).toMatchObject({ name: 'foundation_echo', inputSchema: { type: 'object' }, outputSchema: { type: 'object' } });
    const result = await client.callTool({ name: 'foundation_echo', arguments: { text: 'hello' } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ text: 'hello', client_id: 'foundation-spike' });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify(result.structuredContent) }]);
    const invalid = await client.callTool({ name: 'foundation_echo', arguments: { text: 'hello', user_id: 'forged' } });
    expect(invalid.isError).toBe(true);
    for (const method of ['initialize', 'tools/list', 'tools/call']) {
      expect(exchanges.find((exchange) => exchange.method === method)).toMatchObject({ status: 200, contentType: expect.stringContaining('application/json'), session: null });
    }
    // A fresh client can use the same endpoint; no server-side session is required.
    const second = new Client({ name: 'second-client', version: '1.0.0' });
    try {
      await second.connect(new StreamableHTTPClientTransport(new URL('/mcp', app.url), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
      expect((await second.listTools()).tools[0].name).toBe('foundation_echo');
    } finally { await second.close(); }
  } finally { await client.close(); }
});

it('rejects missing or bad bearer tokens before parsing the MCP body', async () => {
  for (const authorization of ['', 'Bearer wrong']) {
    const response = await fetch(new URL('/mcp', app.url), { method: 'POST', headers: { Authorization: authorization }, body: 'not-json' });
    expect(response.status).toBe(401);
  }
});
