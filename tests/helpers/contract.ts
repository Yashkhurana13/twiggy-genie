import { expect } from 'vitest';
import { DEMO_ACCOUNT } from '@/core/demo-account';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export async function evalToken(url: string, profile: unknown = { diet: 'nonveg', city: 'Bengaluru' }) {
  const response = await fetch(new URL('/api/eval/token', url), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(profile),
  });
  expect(response.status).toBe(200);
  return z.object({ token: z.string() }).parse(await response.json()).token;
}

export async function sessionToken(url: string) {
  const response = await fetch(new URL('/api/auth/login', url), {
    method: 'POST', headers: { origin: new URL(url).origin, 'content-type': 'application/json' }, body: JSON.stringify(DEMO_ACCOUNT),
  });
  expect(response.status).toBe(200);
  const token = response.headers.get('set-cookie')?.match(/twg_session=([^;]+)/)?.[1];
  expect(token).toBeTruthy();
  return token!;
}

export async function mcpClient(url: string, token: string) {
  const client = new Client({ name: 'twiggy-contract', version: '1.0.0' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }));
    await client.listTools();
    return client;
  } catch (error) {
    await client.close();
    throw error;
  }
}

export async function tool<S extends z.ZodType>(client: Client, name: string, args: Record<string, unknown>, schema: S): Promise<z.output<S>> {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError, JSON.stringify(result.content)).not.toBe(true);
  expect(result.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.any(String) })]));
  return schema.parse(result.structuredContent);
}

export async function toolError(client: Client, name: string, args: Record<string, unknown>, code: string) {
  const result = await client.callTool({ name, arguments: args });
  expect(result.isError).toBe(true);
  // SDK 1.x validates any structuredContent against the success schema, even on errors.
  expect(result.structuredContent).toBeUndefined();
  const blocks = z.array(z.object({ type: z.literal('text'), text: z.string() })).parse(result.content);
  const error = z.object({ code: z.string(), message: z.string().min(1), next_step: z.string().min(1) }).parse(JSON.parse(blocks[0].text));
  expect(error.code).toBe(code);
  return error;
}

export function api(url: string, token: string, path: string, method = 'GET', body?: unknown, extra: RequestInit = {}) {
  return fetch(new URL(path, url), {
    ...extra, method,
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...extra.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
