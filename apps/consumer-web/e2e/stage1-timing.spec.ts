import { expect, test } from '@playwright/test';

/**
 * T084 — SC-001: do pedido do código à conta autenticada em ≤ 90 s no p90. Execução sintética: a API é
 * simulada, a chegada do SMS é um atraso (3 s) e a digitação é feita tecla a
 * tecla, como uma pessoa. O tempo real do SMS é medido em staging (T089).
 */
const CHALLENGE = '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0eaa';
const RUNS = 5;
const SMS_DELAY = 3000;
const LIMIT_MS = 90_000;

test('etapa 1 em ≤ 90 s no p90', async ({ page }) => {
  test.setTimeout(RUNS * (SMS_DELAY + 30_000));
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/v1/auth/otp/request') return route.fulfill({ status: 202, json: { challenge_id: CHALLENGE, resend_after_seconds: 60 } });
    if (path === `/v1/auth/otp/${CHALLENGE}/delivery`) return route.fulfill({ json: { delivery_failures: 0, show_support_contact: false } });
    if (path === '/v1/auth/otp/verify') return route.fulfill({ json: { session_id: CHALLENGE, kind: 'consumer', expires_in: 900, access_expires_at: '2026-11-28T12:15:00.000Z' } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-28T12:00:00.000Z', checks: [] } });
  });
  const times: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    await page.goto('/entrar?volta=/loyalty');
    const t0 = Date.now();
    await page.getByLabel('Nome').pressSequentially('Ana Souza', { delay: 60 });
    await page.getByLabel('Celular').pressSequentially('11987654321', { delay: 60 });
    await page.getByRole('button', { name: 'Receber código por SMS' }).click();
    await page.waitForTimeout(SMS_DELAY);
    await page.getByLabel('Código de 6 dígitos').pressSequentially('482913', { delay: 120 });
    await page.getByRole('button', { name: 'Verificar e continuar' }).click();
    await expect(page).toHaveURL(/\/loyalty$/);
    times.push(Date.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p90 = times[Math.min(times.length - 1, Math.ceil(0.9 * times.length) - 1)] as number;
  console.log(`etapa 1: p90 ${(p90 / 1000).toFixed(1)} s em ${RUNS} execuções`);
  expect(p90).toBeLessThanOrEqual(LIMIT_MS);
});
