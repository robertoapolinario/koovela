import { defineConfig } from 'vitest/config';

/**
 * Suíte de isolamento (spec 002, T057; REQ-TEN-044; SC-004): portão de merge próprio. Cada spec
 * acrescenta um `*.isolation.int.test.ts` que registra os seus casos (docs/dev/isolamento.md).
 */
export default defineConfig({
  test: {
    env: { KOOVELA_ENV: 'test' },
    include: ['**/*.isolation.int.test.ts'],
    exclude: ['**/node_modules/**', 'specs/**', 'bkp/**'],
    testTimeout: 180_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
