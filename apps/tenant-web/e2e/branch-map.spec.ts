import { expect, test } from '@playwright/test';

/** P25 (spec 005): na versão compilada, o mapa para marcar a unidade carrega o worker que desenha as ruas. */
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] } });

const B = '0190f0a1-0000-7000-8000-0000000000b1';

test('P25: o worker do mapa sobe e busca os dados', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => void (/worker/i.test(m.text()) && errors.push(m.text())));
  await page.route('**://api.koovela.localhost*/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'hair_salon', state: 'published', price_display: 'public', description: null, health_deposit_cents: null }] } });
    if (pathname === '/v1/tenant/branches' || pathname === '/v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} } });
  });
  // Quem busca os dados de uma fonte GeoJSON é o worker: o pedido só acontece se ele estiver de pé.
  const askedByWorker = page.waitForRequest('https://tiles.openfreemap.org/ponto.geojson', { timeout: 10_000 });
  await page.route('https://tiles.openfreemap.org/**', (r) =>
    r.fulfill({
      json: r.request().url().endsWith('.geojson')
        ? { type: 'FeatureCollection', features: [] }
        : { version: 8, sources: { ponto: { type: 'geojson', data: 'https://tiles.openfreemap.org/ponto.geojson' } }, layers: [{ id: 'ponto', type: 'circle', source: 'ponto' }] },
    }),
  );
  await page.goto('/settings/branches');
  await page.getByRole('button', { name: 'Nova filial' }).click();
  await page.getByRole('button', { name: 'Marcar ponto no mapa' }).click();
  await askedByWorker;
  await expect(page.locator('.kv-map canvas')).toBeVisible();
  expect(errors).toEqual([]);
});
