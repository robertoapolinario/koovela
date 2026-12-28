import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T031 (spec 014, US4; REQ-FIL-030 a 034): P08 com a API simulada (Figma 220:14975 e 220:15298). */
const id = (n: number) => `01950000-0000-7000-8000-0000000000${String(n).padStart(2, '0')}`;
const [B, CORTE, ESCOVA, COR, JULIA, BIA] = [1, 11, 12, 13, 21, 22].map(id) as [string, string, string, string, string, string];
const limits = { discount_bps_max: 5000, lead_min_hours: 2, lead_max_hours: 48, max_offers_per_consumer_week: 2, eligible_since_days_max: 180 };
const rule = {
  version: 3, valid_from: '2026-12-10T12:00:00.000Z', enabled: true, service_ids: [CORTE, ESCOVA], professional_ids: [], weekdays: [2, 3, 4], time_windows: [{ from: '10:00', to: '14:00' }],
  lead_min_hours: 2, lead_max_hours: 24, discount_bps: 2000, eligible_since_days: 90, max_offers_per_consumer_week: 2,
};
const service = (service_id: string, name: string, reais: number, price_kind = 'fixed') => ({ service_id, business_id: B, name, state: 'active', current_version: { price_kind, price: { amount_cents: reais * 100, currency: 'BRL' } } });

async function api(page: Page, { stored = rule as typeof rule | null, allowed = true, status = 200, refuse = false, fee = 1000 as number | null } = {}) {
  const sent: Record<string, unknown>[] = [];
  let current = stored;
  const view = () => ({ business_id: B, allowed, rule: current, limits, idle_fee_bps: fee });
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    if (key === 'GET /v1/tenant/businesses') return route.fulfill({ json: { items: [{ business_id: B, name: 'Studio Bela', slug: 'studio-bela', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
    if (key === 'GET /v1/tenant/catalog/services') return route.fulfill({ json: { items: [service(COR, 'Coloração raiz', 90, 'from'), service(CORTE, 'Corte feminino', 60), service(ESCOVA, 'Escova modelada', 50)], next_cursor: null } });
    if (key === 'GET /v1/tenant/professionals') return route.fulfill({ json: { items: [{ professional_id: JULIA, display_name: 'Júlia Ramos' }, { professional_id: BIA, display_name: 'Bia Lopes' }], next_cursor: null } });
    if (key === 'GET /v1/tenant/idle-rule') return route.fulfill({ status, json: status === 200 ? view() : { code: 'platform.not_found' } });
    if (key === 'PUT /v1/tenant/idle-rule') {
      const { business_id: _b, ...patch } = req.postDataJSON() as Record<string, unknown>;
      sent.push(patch);
      if (refuse) return route.fulfill({ status: 422, json: { code: 'idle.exceeds_platform_limits', detail: 'Ajuste o campo marcado ao limite da Koovela e salve de novo.' } });
      current = { ...(current ?? rule), ...patch } as typeof rule;
      return route.fulfill({ json: view() });
    }
    return route.fulfill({ json: { items: [], flags: {} } });
  });
  return sent;
}
const group = (page: Page, name: string) => page.getByRole('group', { name, exact: true });

test('mostra a regra, a prévia do aviso e quanto o negócio recebe, e salva só depois de mudar, com axe AA', async ({ page }) => {
  const sent = await api(page);
  await page.goto('/idle-slots');
  await expect(group(page, 'Serviços').getByRole('button', { name: 'Corte feminino' })).toHaveAttribute('aria-pressed', 'true');
  await expect(group(page, 'Serviços').getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'false');
  await expect(group(page, 'Profissionais').getByRole('button', { name: 'Todos' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('p08-preview')).toContainText('Vaga hoje às 15:30 com Júlia');
  await expect(page.getByTestId('p08-preview')).toContainText('Corte feminino por R$ 48,00 (-20%). Reserve em até 15 min.');
  const receive = page.getByTestId('p08-receive');
  await expect(receive).toContainText('Taxa de horário ocioso (10%)');
  await expect(receive).toContainText('- R$ 4,80');
  await expect(receive).toContainText('R$ 43,20');
  await expectNoA11yViolations(page);

  await page.getByLabel('Desconto (%)').fill('25');
  await expect(receive).toContainText('R$ 45,00');
  await group(page, 'Serviços').getByRole('button', { name: 'Todos' }).click();
  await group(page, 'Profissionais').getByRole('button', { name: 'Bia Lopes' }).click();
  await expect(page.getByTestId('p08-preview')).toContainText('com Bia');
  await group(page, 'Dias da semana').getByRole('button', { name: 'Seg' }).click();
  await page.getByRole('button', { name: 'Adicionar faixa' }).click();
  await page.getByLabel('Das').nth(1).fill('16:00');
  await page.getByLabel('Até', { exact: true }).nth(1).fill('18:00');
  await page.getByRole('button', { name: 'Remover a faixa 1' }).click();
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  await expect(page.getByText('Regra salva. As ofertas estão ligadas.')).toBeVisible();
  expect(sent).toEqual([
    { enabled: true, service_ids: [], professional_ids: [BIA], weekdays: [1, 2, 3, 4], time_windows: [{ from: '16:00', to: '18:00' }], lead_min_hours: 2, lead_max_hours: 24, discount_bps: 2500, max_offers_per_consumer_week: 2, eligible_since_days: 90 },
  ]);
});

test('sem regra, começa pelos limites e pede o desconto; desativar guarda a regra', async ({ page }) => {
  const sent = await api(page, { stored: null, fee: null });
  await page.goto('/idle-slots');
  await expect(page.getByText('As ofertas estão desligadas')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Desativar' })).toHaveCount(0);
  await expect(page.getByLabel('Até (horas antes)')).toHaveValue('48');
  // Sem desconto e acima do máximo, o próprio campo segura o envio.
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  await page.getByLabel('Desconto (%)').fill('51');
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  expect(sent).toEqual([]);
  await page.getByLabel('Desconto (%)').fill('50');
  await expect(page.getByTestId('p08-receive')).toContainText('A Koovela ainda não definiu a taxa');
  await expect(page.getByTestId('p08-receive')).not.toContainText('Você recebe');
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  await expect(page.getByText('Regra salva.')).toBeVisible();
  expect(sent[0]).toMatchObject({ enabled: true, weekdays: [], time_windows: [], discount_bps: 5000 });
  await page.getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByText('Ofertas desligadas. A regra continua guardada.')).toBeVisible();
  expect(sent[1]).toEqual({ enabled: false });
});

test('recusa do servidor, dia nenhum e faixa invertida mostram o motivo', async ({ page }) => {
  const sent = await api(page, { refuse: true });
  await page.goto('/idle-slots');
  for (const day of ['Ter', 'Qua', 'Qui']) await group(page, 'Dias da semana').getByRole('button', { name: day }).click();
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  await expect(page.getByRole('alert')).toContainText('Escolha pelo menos um dia.');
  await group(page, 'Dias da semana').getByRole('button', { name: 'Sáb' }).click();
  await page.getByLabel('Até', { exact: true }).fill('09:00');
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  await expect(page.getByRole('alert')).toContainText('O fim precisa ser depois do início.');
  expect(sent).toEqual([]);
  await page.getByLabel('Até', { exact: true }).fill('12:00');
  await page.getByRole('button', { name: 'Salvar regra' }).click();
  await expect(page.getByRole('alert')).toContainText('Ajuste o campo marcado ao limite da Koovela');
});

test('em saúde a tela explica por que não existe e leva à fila de espera', async ({ page }) => {
  await api(page, { stored: null, allowed: false });
  await page.goto('/idle-slots');
  await expect(page.getByRole('heading', { name: 'Horário ocioso com desconto não existe para serviços de saúde' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar regra' })).toHaveCount(0);
  await expectNoA11yViolations(page);
  await expect(page.getByRole('link', { name: 'Ver fila de espera' })).toHaveAttribute('href', '/waitlist');
});

test('com a função desligada, a tela continua a de espera', async ({ page }) => {
  await api(page, { status: 404 });
  await page.goto('/idle-slots');
  await expect(page.getByRole('heading', { name: 'Horários ociosos' })).toBeVisible();
  await expect(page.getByLabel('Desconto (%)')).toHaveCount(0);
});
