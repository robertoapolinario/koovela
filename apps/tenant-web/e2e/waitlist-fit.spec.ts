import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T023 (spec 014, US3; REQ-FIL-020 e 021, SC-005): P07 com a API simulada, do horário livre ao encaixe em até 30 s. */
const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [B, BR, PRO, GI, BRUNA, RITA] = [1, 2, 21, 31, 32, 33].map(id) as [string, string, string, string, string, string];
const TZ = 'America/Sao_Paulo';
const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const start = (time: string) => new Date(`${today}T${time}:00-03:00`).toISOString();

const person = (entry_id: string, consumer_name: string, days: number, over: object = {}) => ({
  entry_id, consumer_name, consumer_phone: '+5511988880103', item_kind: 'service', item_id: id(11), item_name: 'Corte + Escova', professional_id: null, professional_name: null,
  period_from: today, period_to: today, day_window: null, queued_at: new Date(Date.now() - days * 86_400_000 - 60_000).toISOString(), ...over,
});

async function api(page: Page, { flag = true, conflict = false, forbidden = false } = {}) {
  let entries = [person(BRUNA, 'Bruna Torres', 5, { day_window: { from: '17:30', to: '17:30' } }), person(GI, 'Gi Matos', 1), person(RITA, 'Rita Campos', 0, { professional_id: PRO, professional_name: 'Júlia Ramos' })];
  let openings = [
    { date: today, professional_id: PRO, professional_name: 'Bia Lopes', starts: [start('16:00'), start('16:30')], entry_ids: [GI] },
    { date: today, professional_id: PRO, professional_name: 'Bia Lopes', starts: [start('17:30')], entry_ids: [BRUNA, GI] },
  ];
  let auto = true;
  const sent: { path: string; body: unknown; key: string | undefined }[] = [];
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    const key = `${req.method()} ${pathname}`;
    if (key === 'GET /v1/flags') return route.fulfill({ json: { version: 'v1', flags: { 'scheduling.waitlist': flag } } });
    if (key === 'GET /v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
    if (key === 'GET /v1/tenant/branches') return route.fulfill({ json: { items: [{ branch_id: BR, business_id: B, name: 'Pinheiros', slug: 'pinheiros', state: 'active', timezone: TZ }] } });
    if (key === 'GET /v1/tenant/agenda') {
      return route.fulfill({ json: { branch_id: BR, view: 'day', date: today, timezone: TZ, professionals: [], appointments: [], free_starts: [], time_offs: [] } });
    }
    if (key === 'GET /v1/tenant/agenda/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': connected\n\n' });
    }
    if (pathname === '/v1/tenant/waitlist/settings') {
      if (req.method() === 'PUT') {
        if (forbidden) return route.fulfill({ status: 403, json: { code: 'authz.forbidden', detail: 'Você não tem acesso a esta ação.' } });
        auto = (req.postDataJSON() as { auto_offer_enabled: boolean }).auto_offer_enabled;
      }
      return route.fulfill({ json: { business_id: B, auto_offer_enabled: auto } });
    }
    if (key === 'GET /v1/tenant/waitlist') {
      expect(searchParams.get('branch_id')).toBe(BR);
      return route.fulfill({ json: { timezone: TZ, waiting_count: entries.length, entries, openings } });
    }
    if (pathname.endsWith('/book')) {
      sent.push({ path: pathname, body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
      if (conflict) return route.fulfill({ status: 409, json: { code: 'scheduling.slot_taken', detail: 'Este horário acabou de ser ocupado.' } });
      const entryId = pathname.split('/')[4];
      entries = entries.filter((e) => e.entry_id !== entryId);
      openings = openings.slice(0, 1);
      return route.fulfill({ status: 201, json: { appointment_id: id(91), state: 'CONFIRMADO', start_at: (req.postDataJSON() as { start: string }).start } });
    }
    return route.fulfill({ json: { items: [], flags: {} } });
  });
  return sent;
}

test('a recepção vê a fila, escolhe quem encaixar e agenda em até 30 s, com axe AA', async ({ page }) => {
  const sent = await api(page);
  await page.goto('/waitlist');
  const started = Date.now();
  await expect(page.getByText('3 pessoas na fila · 2 vagas abertas em 7 dias')).toBeVisible();
  const rows = page.getByTestId('p07-entry');
  await expect(rows.nth(0)).toContainText('Bruna Torres');
  await expect(rows.nth(0)).toContainText('(11) 98888-0103');
  await expect(rows.nth(0)).toContainText('às 17:30');
  await expect(rows.nth(0)).toContainText('5 dias');
  await expect(rows.nth(0)).toContainText('Compatível');
  await expect(rows.nth(2)).toContainText('com Júlia');
  await expect(rows.nth(2)).not.toContainText('Compatível');
  const slot = page.getByTestId('p07-opening').nth(1);
  await expect(slot.getByRole('heading', { name: 'Hoje · 17:30' })).toBeVisible();
  await expect(slot).toContainText('Melhor encaixe: Bruna Torres');
  await expectNoA11yViolations(page);
  await slot.getByLabel('Quem encaixar').selectOption({ label: 'Gi Matos · Corte + Escova' });
  await slot.getByRole('button', { name: 'Encaixar Gi Matos, Hoje · 17:30' }).click();
  await expect(page.getByText('Encaixe feito: Gi Matos, Hoje · 17:30.')).toBeVisible();
  expect(Date.now() - started).toBeLessThan(30_000);
  await expect(rows).toHaveCount(2);
  expect(sent).toEqual([{ path: `/v1/tenant/waitlist/${GI}/book`, body: { start: start('17:30'), professional_id: PRO }, key: expect.any(String) }]);
});

test('só com o teclado: escolhe o horário e encaixa', async ({ page }) => {
  const sent = await api(page);
  await page.goto('/waitlist');
  const slot = page.getByTestId('p07-opening').first();
  await slot.getByLabel('Horário').selectOption({ label: '16:30' });
  await slot.getByRole('button', { name: 'Encaixar Gi Matos, Hoje · 16:30' }).press('Enter');
  await expect(page.getByText('Encaixe feito: Gi Matos, Hoje · 16:30.')).toBeVisible();
  expect(sent[0]?.body).toMatchObject({ start: start('16:30') });
});

test('se o horário acabou de ser ocupado, mostra o motivo e a pessoa continua na fila', async ({ page }) => {
  await api(page, { conflict: true });
  await page.goto('/waitlist');
  await page.getByTestId('p07-opening').nth(1).getByRole('button', { name: /^Encaixar/ }).click();
  await expect(page.getByRole('alert')).toContainText('Este horário acabou de ser ocupado.');
  await expect(page.getByTestId('p07-entry')).toHaveCount(3);
});

test('o Proprietário desliga a oferta automática; quem não pode recebe o motivo e o interruptor não muda', async ({ page }) => {
  await api(page);
  await page.goto('/waitlist');
  const auto = page.getByRole('switch', { name: 'Oferta automática à fila' });
  await expect(auto).toBeChecked();
  await auto.click();
  await expect(auto).not.toBeChecked();
  await page.unrouteAll();
  await api(page, { forbidden: true });
  await page.reload();
  await auto.click();
  await expect(page.getByRole('alert')).toContainText('Você não tem acesso a esta ação.');
  await expect(auto).toBeChecked();
});

for (const flag of [true, false]) {
  test(`com a fila ${flag ? 'ligada' : 'desligada'}, a agenda ${flag ? 'leva' : 'não leva'} à P07`, async ({ page }) => {
    await api(page, { flag });
    const flags = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/flags');
    await page.goto('/agenda');
    await flags;
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByTestId('agenda-waitlist-link')).toHaveCount(flag ? 1 : 0);
  });
}
