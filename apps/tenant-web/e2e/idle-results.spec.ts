import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T041 (spec 014, US6; REQ-FIL-052, SC-007): resultado do período na P08, com a API simulada (Figma 220:14975). */
const B = '01950000-0000-7000-8000-000000000001';
const limits = { discount_bps_max: 5000, lead_min_hours: 2, lead_max_hours: 48, max_offers_per_consumer_week: 2, eligible_since_days_max: 180 };
const december = { sent: 1240, accepted: 31, completed: 27, revenue_cents: 341_000, discount_cents: 68_200, fee_cents: 34_100 as number | null };

async function api(page: Page, { over = {}, status = 200 }: { over?: Partial<typeof december>; status?: number } = {}) {
  const asked: string[] = [];
  await page.clock.setFixedTime(new Date('2026-12-15T15:00:00.000Z'));
  await page.route('**/v1/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
    if (url.pathname === '/v1/tenant/idle-rule') return route.fulfill({ json: { business_id: B, allowed: true, rule: null, limits, idle_fee_bps: 1000 } });
    if (url.pathname === '/v1/tenant/idle-rule/results') {
      const [from, to] = [url.searchParams.get('from'), url.searchParams.get('to')];
      expect(url.searchParams.get('business_id')).toBe(B);
      asked.push(`${from} ${to}`);
      if (status !== 200) return route.fulfill({ status, json: {} });
      return route.fulfill({ json: { from, to, ...december, ...over } });
    }
    return route.fulfill({ json: { items: [], flags: {} } });
  });
  return asked;
}
const results = (page: Page) => page.getByTestId('p08-results');
const card = (page: Page, label: string) => results(page).locator('dl > div', { hasText: label }).locator('dd');

test('abre no mês atual com os seis números e troca o período em um toque, com axe AA', async ({ page }) => {
  const asked = await api(page);
  await page.goto('/idle-slots');
  await expect(results(page).getByRole('button', { name: 'Este mês' })).toHaveAttribute('aria-pressed', 'true');
  for (const [label, value] of [['Ofertas enviadas', '1.240'], ['Ofertas aceitas', '31'], ['Concluídos', '27'], ['Receita', 'R$ 3.410,00'], ['Descontos dados', 'R$ 682,00'], ['Taxa da Koovela', 'R$ 341,00']] as const) {
    await expect(card(page, label)).toHaveText(value);
  }
  await expectNoA11yViolations(page);
  await results(page).getByRole('button', { name: 'Mês passado' }).click();
  await expect.poll(() => asked.at(-1)).toBe('2026-11-01 2026-11-30');
  await results(page).getByRole('button', { name: 'Últimos 90 dias' }).click();
  await expect.poll(() => asked.at(-1)).toBe('2026-09-17 2026-12-15');
  expect([...new Set(asked)]).toEqual(['2026-12-01 2026-12-15', '2026-11-01 2026-11-30', '2026-09-17 2026-12-15']);
});

test('datas escolhidas só consultam quando as duas estão certas', async ({ page }) => {
  const asked = await api(page);
  await page.goto('/idle-slots');
  await expect(card(page, 'Concluídos')).toHaveText('27');
  const before = asked.length;
  await results(page).getByRole('button', { name: 'Escolher datas' }).click();
  await page.getByLabel('Primeiro dia').fill('2026-12-10');
  await page.getByLabel('Último dia').fill('2026-12-01');
  await expect(results(page).getByRole('alert')).toContainText('O último dia precisa ser igual ou depois do primeiro.');
  expect(asked).toHaveLength(before);
  await page.getByLabel('Último dia').fill('2026-12-12');
  await expect(card(page, 'Receita')).toHaveText('R$ 3.410,00');
  expect(asked.at(-1)).toBe('2026-12-10 2026-12-12');
  await expectNoA11yViolations(page);
});

test('sem a resposta de pagamentos, a taxa aparece como indisponível, nunca zero', async ({ page }) => {
  await api(page, { over: { fee_cents: null } });
  await page.goto('/idle-slots');
  await expect(card(page, 'Taxa da Koovela')).toHaveText('Indisponível');
  await expect(card(page, 'Receita')).toHaveText('R$ 3.410,00');
});

test('se o resultado falhar, a regra continua editável', async ({ page }) => {
  await api(page, { status: 503 });
  await page.goto('/idle-slots');
  await expect(results(page).getByRole('alert')).toContainText('Não foi possível carregar o resultado. Tente de novo.');
  await expect(page.getByLabel('Desconto (%)')).toBeEnabled();
});
