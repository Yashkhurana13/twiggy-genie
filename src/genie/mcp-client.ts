import { createHash } from 'node:crypto';
import { createMCPClient } from '@ai-sdk/mcp';
import { eq } from 'drizzle-orm';
import { issueToken } from '@/core/auth';
import { db } from '@/db/client';
import { accessTokens } from '@/db/schema';
import { AppError, type ErrorCode } from '@/core/errors';
import { z } from 'zod';
import type { jsonSchema } from 'ai';
type JsonSchema = Exclude<Parameters<typeof jsonSchema>[0], PromiseLike<unknown> | ((...args: never[]) => unknown)>;

export type ToolDefinition = { name: string; description?: string; inputSchema: JsonSchema };

function safeOrigin(value: string): URL {
  const url = new URL(value);
  if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid MCP origin.');
  return url;
}
function loopback(url: URL): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}
type OriginEnvironment = { APP_URL?: string; VERCEL_ENV?: string; VERCEL_PROJECT_PRODUCTION_URL?: string; VERCEL_URL?: string };
export function mcpOrigin(requestOrigin: string, env: OriginEnvironment = {
  APP_URL: process.env.APP_URL, VERCEL_ENV: process.env.VERCEL_ENV,
  VERCEL_PROJECT_PRODUCTION_URL: process.env.VERCEL_PROJECT_PRODUCTION_URL, VERCEL_URL: process.env.VERCEL_URL,
}): string {
  if (env.APP_URL) return safeOrigin(env.APP_URL).origin;
  const deployment = (env.VERCEL_ENV === 'production' ? env.VERCEL_PROJECT_PRODUCTION_URL : undefined) || env.VERCEL_URL;
  if (deployment) return safeOrigin(deployment.includes('://') ? deployment : `https://${deployment}`).origin;
  const url = safeOrigin(requestOrigin);
  if (!loopback(url)) throw new Error('Untrusted MCP origin.');
  return url.origin;
}

export function modelSchema(name: string, input: ToolDefinition['inputSchema']): ToolDefinition['inputSchema'] {
  const schema = structuredClone(input);
  const hidden = name === 'search_restaurants' ? [] : ['diet', 'exclude_allergens', 'max_total'];
  for (const key of hidden) if (schema.properties) delete schema.properties[key];
  if (Array.isArray(schema.required)) schema.required = schema.required.filter((key) => !hidden.includes(key));
  schema.additionalProperties = false;
  return schema;
}

export async function openMcp(userId: string, requestOrigin: string) {
  // Validate before issuing a credential; request Host and forwarded headers are not an allowlist.
  const origin = mcpOrigin(requestOrigin);
  const token = await issueToken(userId, 'internal', { ttlMs: 5 * 60_000 });
  const revoke = () => db.update(accessTokens).set({ revoked_at: new Date() })
    .where(eq(accessTokens.token_hash, createHash('sha256').update(token).digest('hex')));
  try {
    const client = await createMCPClient({
      transport: { type: 'http', url: `${origin}/mcp`, headers: { Authorization: `Bearer ${token}` }, redirect: 'error' },
      protocolVersionDiscovery: false, maxRetries: 0, initializationOptions: { timeout: 10_000 }, onUncaughtError: () => {},
    });
    try {
      const definitions = (await client.listTools({ options: { timeout: 10_000 } })).tools as ToolDefinition[];
      return {
        definitions,
        async call(name: string, args: Record<string, unknown>): Promise<unknown> {
          // Do not forward the browser/model abort signal: a commerce write must settle before cleanup.
          const result = await client.callTool({ name, arguments: args, options: { timeout: 20_000 } });
          if (result.isError) {
            const blocks = z.array(z.object({ type: z.string(), text: z.string().optional() })).parse(result.content);
            const text = blocks.find(block => block.type === 'text')?.text;
            const failure = z.object({ code: z.string(), message: z.string(), next_step: z.string() }).parse(JSON.parse(text ?? '{}'));
            throw new AppError(failure.code as ErrorCode, failure.message, failure.next_step);
          }
          return result.structuredContent;
        },
        async close() { try { await client.close(); } finally { await revoke(); } },
      };
    } catch (error) { await client.close(); throw error; }
  } catch (error) { await revoke(); throw error; }
}
export type McpConnection = Awaited<ReturnType<typeof openMcp>>;
