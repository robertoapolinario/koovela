import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** P19 · "Quando exigir sinal" (spec 010 US1, REQ-POL-003 e 004). API simulada. */
const BUSINESS = '0190f0a1-0000-7000-8000-00000000000b';
const CORTE = '0190f0a1-0000-7000-8000-0000000000a1';
const BARBA = '0190f0a1-0000-7000-8000-0000000000a2';
const active = {
  number: 1, status: 'active', valid_from: '2026-12-01T12:00:00.000Z', free_cancel_hours: 24, free_reschedule_hours: 12, reschedule_limit: null,
  late_cancel_fee_pct: 0, no_show_fee_pct: 0, grace_minutes: 15, block_app_cancel_outside_window: false, fee_form: 'record_only', deposit_kind: 'percent',
  deposit_value: 0, deposit_payment_minutes: 15, require_deposit_after_no_shows: null, service_deposit_modes: [], exceptions: [],
};

async function open(page: Page, price_display: 'public' | 'never' = 'public') {
  const saved: Record<string, unknown>[] = [];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    if (pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: BUSINESS, name: 'Studio', slug: 'studio', vertical_code: 'nails', state: 'published', price_display, description: null, health_deposit_cents: null }] } });
    if (pathname === '/v1/tenant/branches') return route.fulfill({ json: { items: [] } });
    // Duas páginas: a segunda não pode ficar de fora.
    if (pathname === '/v1/tenant/catalog/services') {
      return route.fulfill({ json: searchParams.get('cursor') ? { items: [{ service_id: BARBA, name: 'Barba' }], next_cursor: null } : { items: [{ service_id: CORTE, name: 'Corte' }], next_cursor: 'p2' } });
    }
    if (pathname === '/v1/tenant/policy/preview') return route.fulfill({ json: { display_text: 'Texto ao cliente.', display_text_sha256: 'x' } });
    if (pathname === '/v1/tenant/policy' && req.method() === 'PUT') {
      saved.push(req.postDataJSON() as Record<string, unknown>);
      return route.fulfill({ json: { ...active, number: 2 } });
    }
    if (pathname === '/v1/tenant/policy') return route.fulfill({ json: { active, scheduled: [], allowed_fee_forms: ['record_only', 'retain_deposit'] } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-16T12:00:00.000Z', checks: [], flags: {} } });
  });
  await page.goto('/settings/policy');
  await expect(page.locator('[data-screen-code="P19"]')).toBeVisible();
  return saved;
}

test('P19: exige sinal de um serviço, com percentual e prazo, e grava a escolha (axe AA)', async ({ page }) => {
  const saved = await open(page);
  await expect(page.getByRole('button', { name: 'Nunca' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Definido em cada serviço' }).click();
  await page.getByLabel('Barba').selectOption({ label: 'Só de cliente novo ou com falta recente' });

  const save = page.getByRole('button', { name: 'Salvar nova versão' });
  await expect(save).toBeDisabled();
  await page.getByLabel('Sinal (% do preço, de 10 a 100)').fill('30');
  await page.getByLabel('Prazo para pagar o sinal (minutos, de 5 a 30)').fill('20');
  await expectNoA11yViolations(page);
  await save.click();
  await expect(page.getByText('Política salva como a versão 2.')).toBeVisible();
  expect(saved).toEqual([
    expect.objectContaining({
      deposit: { kind: 'percent', value: 30, payment_minutes: 20 },
      service_deposit_modes: [{ service_id: CORTE, mode: 'none' }, { service_id: BARBA, mode: 'new_or_recent_no_show' }],
    }),
  ]);
});

test('P19: "Sempre" vale para todos os serviços, com valor fixo em reais', async ({ page }) => {
  const saved = await open(page);
  await page.getByRole('button', { name: 'Sempre' }).click();
  await page.getByLabel('Como calcular o sinal').selectOption('fixed');
  await page.getByLabel('Sinal (R$)').fill('30,50');
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  await expect(page.getByText('Política salva como a versão 2.')).toBeVisible();
  expect(saved[0]).toMatchObject({ deposit: { kind: 'fixed', value: 3050 }, service_deposit_modes: [{ service_id: CORTE, mode: 'all' }, { service_id: BARBA, mode: 'all' }] });
});

test('P19: em saúde não há sinal, e a tela aponta a taxa de agendamento', async ({ page }) => {
  await open(page, 'never');
  await expect(page.getByText('Em saúde, no lugar do sinal vale a taxa de agendamento')).toBeVisible();
  await expect(page.getByText('Quando exigir sinal')).toHaveCount(0);
});
