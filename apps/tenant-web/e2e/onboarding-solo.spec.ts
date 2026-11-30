import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T022 — onboarding do autônomo O01 → O05 (spec 005 US1; SC-001): negócio, categoria, endereço com "só o
 * bairro", espera do provisionamento, troca para o tenant novo, horário e fim no painel; nenhuma das
 * palavras "filial", "colaborador" ou "comissão" no fluxo; axe em cada passo; tempo medido. API simulada
 * (os eventos de 006 e 007 entram pela CLI `fake-event` no ambiente real).
 */
const T = '0190f0a1-0000-7000-8000-00000000000a';
const B = '0190f0a1-0000-7000-8000-0000000000b1';
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const FORBIDDEN = /filia(l|is)|colaborador|comiss(ã|a)o/i;

async function mockApi(page: Page, state: { started: unknown[]; polls: number; switched: unknown[]; hours: unknown[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    switch (`${method} ${url.pathname}`) {
      case 'GET /v1/verticals':
        return json({ items: [{ vertical_code: 'nails', cluster: 'A', category: 'Manicure e pedicure', customer_label: 'cliente', price_display: 'public' }, { vertical_code: 'psychology', cluster: 'B', category: 'Psicologia', customer_label: 'paciente', price_display: 'never' }] });
      case 'GET /v1/slugs/availability':
        return json(url.searchParams.get('slug') === 'app' ? { available: false, reason: 'reserved', suggestions: ['app-2'] } : { available: true, reason: null, suggestions: [] });
      case 'GET /v1/cep/01310100':
        return json({ cep: '01310100', street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' });
      case 'POST /v1/onboarding/clients':
        state.started.push({ body: route.request().postDataJSON(), idem: route.request().headers()['idempotency-key'] });
        return json({ tenant_id: T, tenant_state: 'provisioning', path: 'solo', current_step: 'business', steps: {}, continues_in_background: false }, 202);
      case 'GET /v1/onboarding/progress':
        state.polls += 1;
        return json({ tenant_id: T, tenant_state: 'active', path: 'solo', current_step: 'services', steps: {}, continues_in_background: false });
      case 'POST /v1/auth/switch-tenant':
        state.switched.push(route.request().postDataJSON());
        return json({ session_id: T, kind: 'staff', expires_in: 900, access_expires_at: '2026-11-30T12:15:00.000Z', active_tenant_id: T, tenants: [{ tenant_id: T, roles: ['owner', 'professional'] }] });
      case 'GET /v1/tenant/businesses':
        return json({ items: [{ business_id: B, name: 'Marina Manicure', slug: 'marina-manicure', vertical_code: 'nails', state: 'draft', price_display: 'public', description: null, health_deposit_cents: null }] });
      case 'GET /v1/tenant/branches':
        return json({ items: [{ branch_id: BR, name: 'Marina Manicure', state: 'active', timezone: 'America/Sao_Paulo', slug: null, address_display: 'Bela Vista, São Paulo/SP', contact_phone: null, cloned_from_branch_id: null }] });
      case `GET /v1/tenant/branches/${BR}/opening-hours`:
        return json({ timezone: 'America/Sao_Paulo', version: 0, weekly: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, intervals: [] })), exceptions: [{ date: '2026-12-25', kind: 'closed', intervals: [], source: 'suggested_holiday', holiday_code: 'BR:12-25', confirmed: false }] });
      case `GET /v1/tenant/branches/${BR}/holiday-suggestions`:
        return json({ items: [{ date: '2026-12-25', name: 'Natal', scope: 'national', holiday_code: 'BR:12-25' }] });
      case `PUT /v1/tenant/branches/${BR}/opening-hours`:
        state.hours.push(route.request().postDataJSON());
        return json({ appointments_outside: null, version: 1 });
      case `GET /v1/tenant/businesses/${B}/readiness`:
        return json({ can_publish: false, requirements: [{ key: 'terms_accepted', state: 'pending', blocking: true }, { key: 'service_published', state: 'pending', blocking: true }, { key: 'professional_with_hours', state: 'pending', blocking: true }, { key: 'kyc_approved', state: 'optional', blocking: false }], payment_mode: 'on_site_only' });
      case 'GET /v1/tenant/terms':
        return json({ items: [] });
      default:
        return json({ status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} });
    }
  });
}

async function noForbiddenWords(page: Page) {
  const text = await page.locator('body').innerText();
  expect(text).not.toMatch(FORBIDDEN);
}

test('autônomo do zero até o painel, sem "filial", "colaborador" ou "comissão"', async ({ page }) => {
  const state = { started: [] as unknown[], polls: 0, switched: [] as unknown[], hours: [] as unknown[] };
  await mockApi(page, state);
  const t0 = Date.now();
  await page.goto('/onboarding/o01');
  await expect(page.locator('[data-screen-code="O01"]')).toBeVisible();
  await page.getByLabel('Nome do negócio').fill('Marina Manicure');
  await page.getByLabel('Categoria').selectOption('nails');
  await page.getByLabel('Trabalho sozinho(a)').check();
  await page.getByLabel('Endereço da sua página (koovela.com/…)').fill('marina-manicure');
  await expect(page.getByText('koovela.com/marina-manicure está livre.')).toBeVisible();
  await page.getByLabel('CEP').fill('01310100');
  await expect(page.getByLabel('Rua')).toHaveValue('Avenida Paulista');
  await page.getByLabel('Número').fill('1000');
  await page.getByLabel(/Mostrar só o bairro/).check();
  await noForbiddenWords(page);
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.locator('[data-screen-code="O01-preparing"]')).toBeVisible();
  await noForbiddenWords(page);
  await expect(page.locator('[data-screen-code="O03"]')).toBeVisible({ timeout: 10_000 });
  expect(state.started).toEqual([{ body: { path: 'solo', business_name: 'Marina Manicure', vertical_code: 'nails', slug: 'marina-manicure', solo_location: { cep: '01310100', street: 'Avenida Paulista', number: '1000', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP', visibility: 'neighborhood' } }, idem: expect.stringMatching(/^onb-/) }]);
  expect(state.switched).toEqual([{ tenant_id: T }]);
  await noForbiddenWords(page);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.locator('[data-screen-code="O04"]')).toBeVisible();
  await page.getByTestId('day-2').getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await page.getByRole('button', { name: 'Salvar horário' }).click();
  await expect(page.getByText(/Horário salvo/)).toBeVisible();
  expect(state.hours[0]).toMatchObject({ weekly: expect.arrayContaining([{ weekday: 2, intervals: [{ start: '09:00', end: '18:00' }] }]), exceptions: [expect.objectContaining({ date: '2026-12-25', confirmed: true })] });
  await noForbiddenWords(page);
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.locator('[data-screen-code="O05"]')).toBeVisible();
  await noForbiddenWords(page);
  await page.getByRole('button', { name: 'Ir para o painel' }).click();
  await expect(page.getByTestId('setup-checklist')).toBeVisible();
  // SC-001 é a mediana com gente de verdade; aqui só registramos o tempo do fluxo automatizado.
  test.info().annotations.push({ type: 'tempo-do-fluxo', description: `${Math.round((Date.now() - t0) / 1000)} s` });
});
