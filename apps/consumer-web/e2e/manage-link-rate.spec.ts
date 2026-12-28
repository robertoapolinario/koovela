import { expect, test } from '@playwright/test';

/** W30: pedir outro código antes da hora mostra quanto esperar (REQ-NOT-022). API simulada. */
test('W30: o limite de códigos aparece com o tempo de espera', async ({ page }) => {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/a/tok123/otp/request') {
      return route.fulfill({ status: 429, headers: { 'retry-after': '42' }, contentType: 'application/problem+json', body: JSON.stringify({ code: 'identity.otp_rate_limited', detail: 'Aguarde 42 segundos para pedir outro código.' }) });
    }
    if (pathname === '/v1/a/tok123') {
      return route.fulfill({
        json: {
          appointment_id: '0190f0a1-0000-7000-8000-000000000001', business_name: 'Barbearia Central', branch_name: 'Centro', service_name: 'Corte', professional_name: 'Carlos',
          starts_at: '2026-12-30T14:00:00.000Z', timezone: 'America/Sao_Paulo', state: 'CONFIRMADO', attendance_confirmed: false, can_reschedule: true, can_cancel: true,
        },
      });
    }
    return route.fulfill({ json: { status: 'ok' } });
  });
  await page.goto('/a/tok123');
  await page.getByRole('button', { name: 'Cancelar agendamento' }).click();
  await page.getByRole('button', { name: 'Enviar código de verificação' }).click();
  await expect(page.getByText('Aguarde 42 segundos para pedir outro código.')).toBeVisible();
});
