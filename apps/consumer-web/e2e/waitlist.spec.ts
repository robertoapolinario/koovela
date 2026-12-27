import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** Spec 014, US1 (REQ-FIL-001 a 004): W10 e W19, com a API da fila simulada. */
const BR = '0190f0a1-0000-7000-8000-0000000000c1';
const SV = '0190f0a1-0000-7000-8000-0000000000e1';
const PRO = '01950000-0000-7000-8000-000000000021';
const ENTRY = '01950000-0000-7000-8000-0000000000f1';
const FORM = `/fila?negocio=salao-agata&branch_id=${BR}&kind=service&item_id=${SV}`;
const iso = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const br = (value: string) => `${value.slice(8)}/${value.slice(5, 7)}`;
const entry = {
  entry_id: ENTRY, state: 'active', business_name: 'Salão Ágata', business_slug: 'salao-agata', branch_id: BR, branch_name: 'Centro',
  item_kind: 'service', item_id: SV, item_name: 'Corte feminino', professional_id: PRO, professional_name: 'Júlia Ramos',
  period_from: iso(1), period_to: iso(8), day_window: { from: '12:00', to: '17:59' }, position: 2, queued_at: '2026-11-27T12:00:00.000Z',
};
type Sent = { method: string; path: string; body: Record<string, unknown> | null; key: string | undefined };

/** API simulada que guarda a fila, como a de verdade. */
async function api(page: Page, { items = [] as unknown[], listStatus = 200, joinStatus = 201, flag = true } = {}): Promise<Sent[]> {
  const sent: Sent[] = [];
  const queue = [...items];
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    const method = req.method();
    if (pathname.includes('/waitlist')) {
      if (method === 'GET') return route.fulfill({ status: listStatus, json: listStatus === 200 ? { items: queue } : { code: 'identity.unauthenticated' } });
      sent.push({ method, path: pathname, body: method === 'POST' ? (req.postDataJSON() as Record<string, unknown>) : null, key: req.headers()['idempotency-key'] });
      if (method === 'DELETE') {
        queue.pop();
        return route.fulfill({ status: 204 });
      }
      if (joinStatus !== 201) return route.fulfill({ status: joinStatus, json: { code: 'waitlist.limit_reached', detail: 'Você já está em 3 filas neste estabelecimento.' } });
      queue.push(entry);
      return route.fulfill({ status: 201, json: entry });
    }
    if (pathname === '/v1/flags') return route.fulfill({ json: { version: 'v1', flags: { 'scheduling.waitlist': flag } } });
    if (pathname.endsWith('/availability')) return route.fulfill({ json: { professionals: [{ professional_id: PRO, display_name: 'Júlia Ramos' }], days: [] } });
    return route.fulfill({ json: { items: [] } });
  });
  return sent;
}

test('entra na fila com profissional, período e parte do dia, e vê a posição, com axe AA', async ({ page }) => {
  const sent = await api(page);
  await page.goto(FORM);
  const form = page.getByRole('form', { name: 'Entrar em uma fila' });
  await expect(form).toContainText('Salão Ágata · Corte feminino');
  await expect(page.getByText('Você não está em nenhuma fila de espera.')).toBeVisible();
  await form.getByLabel('Profissional').selectOption({ label: 'Júlia Ramos' });
  await form.getByLabel('De', { exact: true }).fill(iso(1));
  await form.getByLabel('Até', { exact: true }).fill(iso(8));
  await form.getByRole('button', { name: 'Tarde' }).click();
  await expectNoA11yViolations(page);
  await form.getByRole('button', { name: 'Entrar na fila' }).click();
  await expect(page.getByText('Você entrou na fila. Avisamos assim que abrir uma vaga.')).toBeVisible();
  const row = page.getByRole('listitem').filter({ hasText: 'Corte feminino · Salão Ágata' });
  await expect(row).toContainText(`${br(iso(1))} a ${br(iso(8))} · tarde · com Júlia`);
  await expect(row).toContainText('2º na fila');
  await expectNoA11yViolations(page);
  expect(sent).toEqual([
    {
      method: 'POST',
      path: '/v1/consumer/businesses/salao-agata/waitlist',
      body: { branch_id: BR, item_kind: 'service', item_id: SV, professional_id: PRO, period_from: iso(1), period_to: iso(8), day_window: { from: '12:00', to: '17:59' } },
      key: expect.any(String),
    },
  ]);
});

test('só com o teclado: horário específico vai como uma faixa de um horário só', async ({ page }) => {
  const sent = await api(page);
  await page.goto(FORM);
  await page.getByRole('button', { name: 'Horário específico' }).press('Enter');
  await page.getByLabel('Horário', { exact: true }).fill('14:30');
  await page.getByRole('button', { name: 'Entrar na fila' }).press('Enter');
  await expect(page.getByText('2º na fila')).toBeVisible();
  expect(sent[0]?.body).toMatchObject({ professional_id: null, day_window: { from: '14:30', to: '14:30' } });
});

test('o período não passa de 30 dias a partir de hoje', async ({ page }) => {
  const sent = await api(page);
  await page.goto(FORM);
  await expect(page.getByLabel('Até', { exact: true })).toHaveValue(iso(7));
  await page.getByLabel('Até', { exact: true }).fill(iso(31));
  await page.getByRole('button', { name: 'Entrar na fila' }).click();
  await expect(page.getByLabel('Até', { exact: true })).toBeFocused();
  expect(sent).toEqual([]);
});

test('no limite de filas, mostra o motivo; pela lista, sai da fila', async ({ page }) => {
  const sent = await api(page, { items: [entry], joinStatus: 409 });
  await page.goto(FORM);
  await page.getByRole('button', { name: 'Entrar na fila', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Você já está em 3 filas neste estabelecimento.');
  await page.getByRole('button', { name: 'Sair da fila de Corte feminino em Salão Ágata' }).click();
  await expect(page.getByText('Você saiu da fila.')).toBeVisible();
  await expect(page.getByText('Você não está em nenhuma fila de espera.')).toBeVisible();
  expect(sent.at(-1)).toMatchObject({ method: 'DELETE', path: `/v1/consumer/waitlist/${ENTRY}` });
});

test('sem login, pede para entrar e volta à mesma fila', async ({ page }) => {
  await api(page, { listStatus: 401 });
  await page.goto(FORM);
  await expect(page.getByRole('link', { name: 'Entrar', exact: true })).toHaveAttribute('href', `/entrar?volta=${encodeURIComponent(FORM)}`);
});

for (const flag of [true, false]) {
  test(`com a fila ${flag ? 'ligada, a W10 leva ao formulário' : 'desligada, a W10 não mostra o cartão'}`, async ({ page }) => {
    await api(page, { flag });
    const flags = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/flags');
    await page.goto(`http://koovela.localhost:4170/salao-agata/agendar?branch_id=${BR}&item_kind=service&item_id=${SV}`);
    await flags;
    const card = page.getByTestId('waitlist-card');
    if (!flag) return expect(card).toHaveCount(0);
    await expect(card).toContainText('Entre na fila de espera e avisamos se abrir vaga');
    expect(new URL((await card.getAttribute('href')) ?? '', page.url()).search).toBe(`?negocio=salao-agata&branch_id=${BR}&kind=service&item_id=${SV}`);
  });
}
