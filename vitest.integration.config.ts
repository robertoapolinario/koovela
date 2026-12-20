import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    env: { KOOVELA_ENV: 'test' },
    include: ['**/*.integration.test.ts', '**/*.int.test.ts'],
    // A suíte de isolamento roda à parte, como portão próprio (pnpm test:isolation; spec 002, T057).
    exclude: ['**/node_modules/**', 'specs/**', 'bkp/**', '**/*.isolation.int.test.ts'],
    testTimeout: 180_000,
    hookTimeout: 300_000,
    fileParallelism: false,
  },
});
