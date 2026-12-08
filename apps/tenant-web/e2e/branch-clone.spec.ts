import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T035 — P25 (Figma 15:3078): clonar uma filial (nasce em rascunho, sem endereço, telefone nem equipe) e
 * ativá-la, com axe. A meta de 10 min de trabalho é acompanhada pela métrica do painel (T069).
 */
const B = '0190f0a1-0000-7000-8000-0000000000b1';
const SRC = '0190f0a1-0000-7000-8000-0000000000c1';
const NEW = '0190f0a1-0000-7000-8000-0000000000c9';

async function mockApi(page: Page, state: { branches: Record<string, unknown>[]; calls: string[] }) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    state.calls.push(key);
    if (key === 'GET /v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'hair_salon', state: 'published', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (key === 'GET /v1/tenant/branches') return route.fulfill({ json: { items: state.branches } });
    if (key === `POST /v1/tenant/branches/${SRC}/clone`) {
      const b = { branch_id: NEW, name: route.request().postDataJSON().name, state: 'draft', timezone: 'America/Sao_Paulo', slug: null, address_display: null, contact_phone: null, cloned_from_branch_id: SRC };
      state.branches.push(b);
      return route.fulfill({ status: 201, json: b });
    }
    if (key === `POST /v1/tenant/branches/${NEW}/state`) {
      Object.assign(state.branches[1] as object, { state: 'active' });
      return route.fulfill({ json: { branch_id: NEW, state: 'active' } });
    }
    if (key === 'GET /v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} } });
  });
}

test('P25: clonar Pinheiros, conferir o que é copiado e ativar a nova filial', async ({ page }) => {
  const state = { branches: [{ branch_id: SRC, name: 'Pinheiros', state: 'active', timezone: 'America/Sao_Paulo', slug: 'pinheiros', address_display: 'R. dos Pinheiros, 870 · Pinheiros, São Paulo/SP', contact_phone: '11987654321', cloned_from_branch_id: null }] as Record<string, unknown>[], calls: [] as string[] };
  await mockApi(page, state);
  await page.goto('/settings/branches');
  await expect(page.locator('[data-screen-code="P25"]')).toBeVisible();
  await page.getByRole('button', { name: 'Clonar' }).click();
  await expect(page.getByText('Endereço, telefone e equipe não são copiados.')).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByLabel('Nome da nova filial').fill('Itaim Bibi');
  await page.getByRole('button', { name: 'Criar filial' }).click();
  await expect(page.getByText('Filial Itaim Bibi criada em rascunho.')).toBeVisible();
  await expect(page.getByTestId('branch-row')).toHaveCount(2);
  await page.getByTestId('branch-row').nth(1).getByRole('button', { name: 'Ativar' }).click();
  await expect(page.getByText('Itaim Bibi ativada.')).toBeVisible();
  expect(state.calls).toContain(`POST /v1/tenant/branches/${NEW}/state`);
});

test('P25: busca CEP, abre mapa manual em geocode_manual_required e cria filial com geo_point', async ({ page }) => {
  let createdBody: Record<string, unknown> | undefined;
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const key = `${route.request().method()} ${url.pathname}`;
    if (key === 'GET /v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'hair_salon', state: 'published', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (key === 'GET /v1/tenant/branches') return route.fulfill({ json: { items: [{ branch_id: SRC, name: 'Pinheiros', state: 'active', timezone: 'America/Sao_Paulo', slug: 'pinheiros', address_display: 'R. dos Pinheiros, 870', contact_phone: null, cloned_from_branch_id: null }] } });
    if (key === 'GET /v1/cep/01310100') return route.fulfill({ json: { cep: '01310100', street: 'Avenida Paulista', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP' } });
    if (key === 'POST /v1/tenant/branches') {
      const body = route.request().postDataJSON() as { address?: { geo_point?: unknown } };
      if (!body.address?.geo_point) {
        return route.fulfill({ status: 422, json: { code: 'tenancy.geocode_manual_required', detail: 'Não encontramos o endereço no mapa. Marque o ponto manualmente.' } });
      }
      createdBody = body as Record<string, unknown>;
      return route.fulfill({ status: 201, json: { branch_id: NEW, name: 'Paulista', state: 'draft', timezone: 'America/Sao_Paulo', slug: null, address_display: 'Av. Paulista, 1000', contact_phone: null, cloned_from_branch_id: null } });
    }
    if (key === 'GET /v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} } });
  });
  await page.goto('/settings/branches');
  await page.getByRole('button', { name: 'Nova filial' }).click();
  await page.getByLabel('Nome da nova filial').fill('Paulista');
  await page.getByLabel('CEP').fill('01310100');
  await expect(page.getByLabel('Rua')).toHaveValue('Avenida Paulista');
  await expect(page.getByLabel('Cidade')).toHaveValue('São Paulo');
  await page.getByLabel('Número').fill('1000');
  await page.getByRole('button', { name: 'Criar filial' }).click();
  await expect(page.getByTestId('manual-geo-picker')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Marque o ponto manualmente');
  await expectNoA11yViolations(page);
  await page.getByLabel('Latitude').fill('-23.5614');
  await page.getByLabel('Longitude').fill('-46.6559');
  await page.getByRole('button', { name: 'Criar filial' }).click();
  await expect(page.getByText('Filial Paulista criada em rascunho.')).toBeVisible();
  expect(createdBody?.address).toMatchObject({ cep: '01310100', street: 'Avenida Paulista', number: '1000', city: 'São Paulo', state: 'SP', geo_point: { lat: -23.5614, lng: -46.6559 } });
});
