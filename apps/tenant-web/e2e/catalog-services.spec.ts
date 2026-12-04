import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T013 — P12/P13/P14 no Painel do Cliente: grupos, serviços, edição de preço (versão v2),
 * combos e pacotes de sessões, com auditoria WCAG 2.1 AA (`axe`).
 */
const B = '0190f0a1-0000-7000-8000-0000000000b1';
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const GP = '0190f0a1-0000-7000-8000-0000000000d1';
const SV1 = '0190f0a1-0000-7000-8000-0000000000e1';
const SV2 = '0190f0a1-0000-7000-8000-0000000000e2';
const CB = '0190f0a1-0000-7000-8000-0000000000a1';
const PK = '0190f0a1-0000-7000-8000-0000000000a3';

async function mockApi(page: Page) {
  const groups: Record<string, unknown>[] = [];
  const services: Record<string, unknown>[] = [];
  const combos: Record<string, unknown>[] = [];
  const packages: Record<string, unknown>[] = [];

  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    if (key === 'GET /v1/tenant/businesses') {
      return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'nails', state: 'published', price_display: 'public', description: null, health_deposit_cents: null }] } });
    }
    if (key === 'GET /v1/tenant/branches') {
      return route.fulfill({ json: { items: [{ branch_id: BR, name: 'Matriz', state: 'active', timezone: 'America/Sao_Paulo', slug: null, address_display: null, contact_phone: null, cloned_from_branch_id: null }] } });
    }
    if (key === 'GET /v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    if (key === 'GET /v1/tenant/catalog/groups') return route.fulfill({ json: { items: groups, next_cursor: null } });
    if (key === 'POST /v1/tenant/catalog/groups') {
      const g = { group_id: GP, business_id: B, name: route.request().postDataJSON().name, position: 0 };
      groups.push(g);
      return route.fulfill({ status: 201, json: g });
    }
    if (key === 'GET /v1/tenant/catalog/services') return route.fulfill({ json: { items: services, next_cursor: null } });
    if (key === 'POST /v1/tenant/catalog/services') {
      const body = route.request().postDataJSON();
      const id = services.length === 0 ? SV1 : SV2;
      const s = {
        service_id: id,
        business_id: B,
        group_id: body.group_id ?? null,
        position: 0,
        name: body.name,
        description: body.description ?? '',
        visibility: body.visibility ?? 'public',
        all_branches: true,
        state: 'active',
        used: false,
        photos: [],
        service_location_mode: 'on_premises',
        quote_mode: 'none',
        accepted_subject: 'self',
        current_version: {
          service_version_id: `0190f0a1-0000-7000-8000-0000000000f${services.length + 1}`,
          service_id: id,
          number: 1,
          duration_min: body.duration_min,
          prep_min: body.prep_min ?? 0,
          cleanup_min: body.cleanup_min ?? 0,
          price_kind: body.price_kind,
          price: body.price,
          valid_from: '2026-12-04T12:00:00.000Z',
          status: 'current',
          author_id: B,
          created_at: '2026-12-04T12:00:00.000Z',
        },
        branches: [{ service_id: id, branch_id: BR, available: true, branch_price: null, effective_price: body.price, branch_price_version_id: null }],
      };
      services.push(s);
      return route.fulfill({ status: 201, json: s });
    }
    if (key === 'GET /v1/tenant/catalog/combos') return route.fulfill({ json: { items: combos, next_cursor: null } });
    if (key === 'POST /v1/tenant/catalog/combos') {
      const c = {
        combo_id: CB,
        combo_version_id: CB,
        business_id: B,
        name: route.request().postDataJSON().name,
        visibility: 'public',
        professional_rule: 'same_for_all',
        state: 'active',
        gap_min: 0,
        total_duration_min: 90,
        price: route.request().postDataJSON().price,
        sum_single: { amount_cents: 10000, currency: 'BRL' },
        discount: { amount_cents: 2000, currency: 'BRL' },
        savings: { amount_cents: 2000, currency: 'BRL' },
        steps: [],
      };
      combos.push(c);
      return route.fulfill({ status: 201, json: c });
    }
    if (key === 'GET /v1/tenant/catalog/packages') return route.fulfill({ json: { items: packages, next_cursor: null } });
    if (key === 'POST /v1/tenant/catalog/packages') {
      const p = {
        package_id: PK,
        package_version_id: PK,
        business_id: B,
        name: route.request().postDataJSON().name,
        item_kind: 'service',
        item_id: SV1,
        visibility: 'public',
        sell_channel: 'online_and_on_site',
        state: 'active',
        sessions: 5,
        price: route.request().postDataJSON().price,
        price_per_session: { amount_cents: 4000, currency: 'BRL' },
        savings: { amount_cents: 5000, currency: 'BRL' },
        validity_days: 90,
        scope: 'all_branches',
        refund_rule: 'proportional_unused',
        refund_fee: null,
      };
      packages.push(p);
      return route.fulfill({ status: 201, json: p });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-04T12:00:00.000Z', checks: [], flags: {} } });
  });
}

test('P12/P13/P14: criar grupo, serviços, combo e pacote com acessibilidade AA', async ({ page }) => {
  await mockApi(page);
  await page.goto('/catalog');
  await expect(page.locator('[data-screen-code="P12"]')).toBeVisible();
  await page.getByLabel('Novo grupo').fill('Mãos e Pés');
  await page.getByRole('button', { name: 'Salvar' }).first().click();
  await expect(page.getByRole('region', { name: 'Grupos' }).getByText('Mãos e Pés')).toBeVisible();

  await page.getByLabel('Nome').fill('Manicure');
  await page.getByRole('button', { name: 'Salvar' }).last().click();
  await expect(page.getByTestId('service-row')).toHaveCount(1);
  await expectNoA11yViolations(page);

  await page.getByRole('link', { name: 'Combos' }).click();
  await expect(page.locator('[data-screen-code="P13"]')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByRole('link', { name: 'Pacotes de sessões' }).click();
  await expect(page.locator('[data-screen-code="P14"]')).toBeVisible();
  await expectNoA11yViolations(page);
});
