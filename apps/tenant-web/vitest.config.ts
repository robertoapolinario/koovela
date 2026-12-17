import { defineConfig } from 'vitest/config';

/**
 * Testes de unidade das telas, sem o plugin do React Router do vite.config.ts: o plugin trata cada arquivo de
 * routes/ como módulo de rota (loader, HMR) e quebra a renderização isolada da tela.
 */
export default defineConfig({
  esbuild: { jsx: 'automatic' },
  test: { include: ['app/**/*.test.{ts,tsx}'] },
});
