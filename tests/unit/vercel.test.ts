import { globSync, readFileSync, statSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { expect, it } from 'vitest';

it('enables Vercel cancellation only for the order events route among real app files', () => {
  const config = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
    functions?: Record<string, { supportsCancellation?: boolean }>;
  };
  const patterns = Object.entries(config.functions ?? {})
    .filter(([, settings]) => settings.supportsCancellation === true)
    .map(([pattern]) => pattern);
  const files = globSync('src/app/**/*').filter((file) => statSync(file).isFile());
  expect(files).toContain('src/app/api/chat/route.ts');
  expect(files).toContain('src/app/mcp/route.ts');
  expect(files.filter((file) => patterns.some((pattern) => matchesGlob(file, pattern))))
    .toEqual(['src/app/api/orders/[id]/events/route.ts']);
});
