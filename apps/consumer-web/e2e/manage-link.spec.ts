import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T027 (spec 011, SC-005): Confirmar presença, remarcar e cancelar pelo link de gestão
 * em até 3 toques, sem instalar nada, com verificação de acessibilidade (axe).
 */
async function mockManageLinkApi(page: Page) {
  let state = 'CONFIRMADO';
  let attendanceConfirmed = false;
  let startsAt = '2026-12-20T14:00:00.000Z';

  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();

    if (url.pathname === '/v1/a/tok123' && method === 'GET') {
      return route.fulfill({
        json: {
          appointment_id: '0190f0a1-0000-7000-8000-000000000001',
          business_name: 'Barbearia Central',
          branch_name: 'Unidade Centro',
          service_name: 'Corte Masculino',
          professional_name: 'Carlos',
          starts_at: startsAt,
          timezone: 'America/Sao_Paulo',
          state,
          attendance_confirmed: attendanceConfirmed,
          can_reschedule: true,
          can_cancel: true,
        },
      });
    }

    if (url.pathname === '/v1/a/tok123/confirm-attendance' && method === 'POST') {
      attendanceConfirmed = true;
      return route.fulfill({ json: { confirmed: true } });
    }

    if (url.pathname === '/v1/a/tok123/otp/request' && method === 'POST') {
      return route.fulfill({ status: 201, json: { challenge_id: '0190f0a1-0000-7000-8000-000000000099', phone_masked: '(11) *****-4321', expires_at: '2026-12-20T14:10:00.000Z' } });
    }

    if (url.pathname === '/v1/a/tok123/reschedule' && method === 'POST') {
      const body = route.request().postDataJSON() as { otp_challenge_id?: string; code?: string; start?: string };
      if (body.otp_challenge_id !== '0190f0a1-0000-7000-8000-000000000099' || body.code !== '123456') return route.fulfill({ status: 403 });
      state = 'REAGENDADO';
      if (body.start) startsAt = body.start;
      return route.fulfill({ json: { state } });
    }

    if (url.pathname === '/v1/a/tok123/cancel' && method === 'POST') {
      const body = route.request().postDataJSON() as { otp_challenge_id?: string; code?: string };
      if (body.otp_challenge_id !== '0190f0a1-0000-7000-8000-000000000099' || body.code !== '123456') return route.fulfill({ status: 403 });
      state = 'CANCELADO_USUARIO';
      return route.fulfill({ json: { state } });
    }

    return route.fulfill({ json: { status: 'ok' } });
  });
}

test('T027: confirmar presença sem OTP, remarcar e cancelar com OTP e axe AA', async ({ page }) => {
  await mockManageLinkApi(page);
  await page.goto('/a/tok123');

  await expect(page.locator('[data-screen-code="W30"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Corte Masculino' })).toBeVisible();
  await expectNoA11yViolations(page);

  // 1. Confirmar presença sem OTP (1 toque)
  await page.getByRole('button', { name: 'Confirmar presença' }).click();
  await expect(page.getByText('Presença confirmada!')).toBeVisible();

  // 2. Remarcar com OTP
  await page.getByRole('button', { name: 'Remarcar' }).click();
  await page.getByLabel('Novo horário').fill('2026-12-21T15:00');
  await page.getByRole('button', { name: 'Enviar código de verificação' }).click();
  await page.getByLabel('Código de verificação (OTP)').fill('123456');
  await page.getByRole('button', { name: 'Confirmar remarcação' }).click();
  await expect(page.getByText('Agendamento remarcado!')).toBeVisible();
  await expect(page.getByText('Enviamos um novo link com o horário atualizado.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remarcar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cancelar agendamento' })).toHaveCount(0);

  // 3. Cancelar com OTP em uma página nova, com agendamento CONFIRMADO
  const cancelPage = await page.context().newPage();
  await mockManageLinkApi(cancelPage);
  await cancelPage.goto('/a/tok123');
  await cancelPage.getByRole('button', { name: 'Cancelar agendamento' }).click();
  await cancelPage.getByRole('button', { name: 'Enviar código de verificação' }).click();
  await cancelPage.getByLabel('Código de verificação (OTP)').fill('123456');
  await cancelPage.getByRole('button', { name: 'Confirmar cancelamento' }).click();
  await expect(cancelPage.getByText('Agendamento cancelado.')).toBeVisible();
  await expectNoA11yViolations(cancelPage);
  await cancelPage.close();
});
