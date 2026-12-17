import { expect, test } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** P19 · Política de cancelamento e no-show (spec 010 US1/US6): carrega a vigente, mostra o texto ao cliente e salva nova versão. API simulada. */
const BUSINESS = '0190f0a1-0000-7000-8000-00000000000b';
const active = {
  number: 1,
  status: 'active',
  valid_from: '2026-12-01T12:00:00.000Z',
  free_cancel_hours: 24,
  free_reschedule_hours: 12,
  reschedule_limit: null,
  late_cancel_fee_pct: 50,
  no_show_fee_pct: 100,
  grace_minutes: 15,
  block_app_cancel_outside_window: false,
  fee_form: 'record_only',
  deposit_kind: 'percent',
  deposit_value: 0,
  deposit_payment_minutes: 15,
  require_deposit_after_no_shows: null,
  service_deposit_modes: [],
  exceptions: [],
};

test('P19: carrega a política vigente, pré-visualiza e salva a versão 2 com axe AA', async ({ page }) => {
  const saved: unknown[] = [];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: BUSINESS, name: 'Studio', slug: 'studio', vertical_code: 'nails', state: 'active', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (pathname === '/v1/tenant/branches') return route.fulfill({ json: { items: [] } });
    if (pathname === '/v1/tenant/policy' && req.method() === 'GET') return route.fulfill({ json: { active, scheduled: [], allowed_fee_forms: ['record_only', 'retain_deposit'] } });
    if (pathname === '/v1/tenant/policy/preview') {
      const body = req.postDataJSON() as { policy: { free_cancel_hours: number } };
      return route.fulfill({ json: { display_text: `Cancelamento gratuito até ${body.policy.free_cancel_hours}h antes do horário.`, display_text_sha256: 'x' } });
    }
    if (pathname === '/v1/tenant/policy' && req.method() === 'PUT') {
      saved.push(req.postDataJSON());
      return route.fulfill({ json: { ...active, number: 2, free_cancel_hours: 48 } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-16T12:00:00.000Z', checks: [], flags: {} } });
  });

  await page.goto('/settings/policy');
  await expect(page.locator('[data-screen-code="P19"]')).toBeVisible();
  const cancel = page.getByLabel('Cancelamento gratuito até (horas antes)');
  await expect(cancel).toHaveValue('24');
  await expect(page.getByTestId('policy-preview-text')).toHaveText('Cancelamento gratuito até 24h antes do horário.');
  await expect(page.getByText('Versão 1 · vigente desde')).toBeVisible();
  await expectNoA11yViolations(page);

  await cancel.fill('48');
  await expect(page.getByTestId('policy-preview-text')).toHaveText('Cancelamento gratuito até 48h antes do horário.');
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  await expect(page.getByText('Política salva como a versão 2.')).toBeVisible();
  expect(saved).toEqual([expect.objectContaining({ business_id: BUSINESS, free_cancel_hours: 48, fee_form: 'record_only' })]);
  await expectNoA11yViolations(page);
});
