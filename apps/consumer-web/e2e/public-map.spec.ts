import { expect, test } from '@playwright/test';

/** W07 (spec 005): na versão compilada, o mapa da localização carrega o worker que desenha as ruas. */
test.use({ launchOptions: { args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'] } });

test('W07: o worker do mapa sobe e busca os dados', async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (m) => void (/worker/i.test(m.text()) && errors.push(m.text())));
  await page.route('**://api.koovela.localhost*/**', (r) => r.fulfill({ status: 204 }));
  // Quem busca os dados de uma fonte GeoJSON é o worker: o pedido só acontece se ele estiver de pé.
  const askedByWorker = page.waitForRequest('https://tiles.openfreemap.org/ponto.geojson', { timeout: 10_000 });
  await page.route('https://tiles.openfreemap.org/**', (r) =>
    r.fulfill({
      json: r.request().url().endsWith('.geojson')
        ? { type: 'FeatureCollection', features: [] }
        : { version: 8, sources: { ponto: { type: 'geojson', data: 'https://tiles.openfreemap.org/ponto.geojson' } }, layers: [{ id: 'ponto', type: 'circle', source: 'ponto' }] },
    }),
  );
  await page.goto('http://koovela.localhost:4170/salao-agata');
  await askedByWorker;
  await expect(page.locator('.kv-map canvas')).toBeVisible();
  expect(errors).toEqual([]);
});
