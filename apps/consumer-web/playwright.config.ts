import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  reporter: [['list']],
  use: { baseURL: 'http://app.koovela.localhost:4170', ...devices['Desktop Chrome'] },
  webServer: [
    // API pública simulada para o SSR da página do estabelecimento (spec 005).
    { command: 'node e2e/mock-public-api.ts', url: 'http://127.0.0.1:4181/v1/health', reuseExistingServer: false, timeout: 30_000 },
    { command: 'KOOVELA_API_INTERNAL_URL=http://127.0.0.1:4181 PORT=4170 NODE_ENV=production node server.ts', url: 'http://127.0.0.1:4170/healthz', reuseExistingServer: false, timeout: 60_000 },
  ],
});
