import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

try { process.loadEnvFile('.env.local'); } catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'node',
    setupFiles: ['tests/helpers/env.ts'],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: { name: 'main', include: ['tests/**/*.test.{ts,tsx}'], exclude: ['tests/contract/**'] },
      },
      {
        extends: true,
        test: { name: 'contract', include: ['tests/contract/**/*.test.ts'], globalSetup: ['tests/helpers/contract-setup.ts'] },
      },
    ],
  },
});
