import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    env: { KOOVELA_ENV: 'test' },
  },
});
