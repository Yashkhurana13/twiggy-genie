import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

export function createSpikeServer(): McpServer {
  const server = new McpServer({ name: 'twiggy-foundation-spike', version: '1.0.0' });
  server.registerTool('foundation_echo', {
    description: 'Echo test text to verify the foundation transport. No ordering action is performed.',
    inputSchema: z.strictObject({ text: z.string() }),
    outputSchema: z.object({ text: z.string(), client_id: z.string() }),
  }, async ({ text }, context) => {
    const clientId = context.http?.authInfo?.clientId;
    if (!clientId) throw new Error('Authenticated tool context is missing.');
    const output = { text, client_id: clientId };
    return { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output };
  });
  return server;
}
