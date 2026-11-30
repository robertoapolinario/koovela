import { expect, test } from '@playwright/test';

const H = { host: 'koovela.localhost:4170' };

/**
 * T038 — chegada pelo QR e pelo link (spec 005; REQ-NEG-044/045/047): a visita conta com a origem
 * certa (`?src=qr`, `?src=link`, senão direto), a origem fica em cookie de primeira parte para o
 * agendamento, e a pré-visualização (Open Graph) traz nome, capa e cidade.
 */
test('QR conta como qr, link como link, sem origem como direto; cookie só com a origem', async ({ page, context }) => {
  const visits: unknown[] = [];
  await page.route('**://api.koovela.localhost*/**', async (r) => {
    if (r.request().method() === 'POST' && r.request().url().endsWith('/v1/public/salao-agata/visits')) visits.push(r.request().postDataJSON());
    return r.fulfill({ status: 204 });
  });
  await page.route('https://tiles.openfreemap.org/**', (r) => r.abort());
  await page.goto('http://koovela.localhost:4170/salao-agata?src=qr');
  await expect.poll(() => visits.length).toBe(1);
  await page.goto('http://koovela.localhost:4170/salao-agata/centro?src=link');
  await expect.poll(() => visits.length).toBe(2);
  await page.goto('http://koovela.localhost:4170/salao-agata');
  await expect.poll(() => visits.length).toBe(3);
  expect(visits).toEqual([{ src: 'qr' }, { src: 'link', branch: 'centro' }, { src: 'direct' }]);
  const cookie = (await context.cookies()).find((c) => c.name === 'kv_src');
  expect(cookie?.value).toBe('link');
});

test('pré-visualização para redes e mensageiros: nome, capa e cidade', async ({ request }) => {
  const html = await (await request.get('http://127.0.0.1:4170/salao-agata', { headers: H })).text();
  expect(html).toContain('<meta property="og:title" content="Salão Ágata"');
  expect(html).toContain('<meta property="og:image" content="https://cdn.koovela.com/t/x/media/m/1280.webp"');
  expect(html).toMatch(/<meta property="og:description" content="Salão · [^"]*São Paulo\/SP"/);
  expect(html).toContain('<link rel="canonical" href="https://koovela.com/salao-agata"');
});
