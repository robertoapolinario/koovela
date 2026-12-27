import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T030 e T031 (spec 016, US4): G30 e G31, fila, decisão e termos da triagem (Figma 203:12891 e 203:13181). API simulada. */
const item = (n: number, over = {}) => ({
  review_id: `01950000-0000-7000-8000-00000000009${n}`,
  kind: 'reported',
  reason: 'unrelated',
  report_note: 'A cliente fala de outro salão da mesma rua.',
  due_at: new Date(Date.now() + 86_400_000).toISOString(),
  rating: 2,
  comment: 'Esperei 25 minutos.',
  author_display: 'Kátia M.',
  service_month: '2026-11',
  business_name: 'Studio Bela',
  branch_name: 'Pinheiros',
  professional_name: 'Bia Lopes',
  ...over,
});
type Item = ReturnType<typeof item>;
const HELD = { kind: 'held', reason: 'personal_data', report_note: null, comment: 'Me chama no (••) •••••-••21', business_name: null, branch_name: null, professional_name: null, due_at: new Date(Date.now() - 3_600_000).toISOString() };

async function api(page: Page, { profile = 'support', off = false, refuse = 0 } = {}) {
  const calls = { decisions: [] as unknown[], saves: [] as unknown[], kinds: [] as (string | null)[], refuse };
  let queue = [item(1, HELD), item(2)] as Item[];
  let versions = [{ version: 1, offensive: ['termo'], health: ['laudo'], spike_min: 5, created_at: '2026-12-10T12:00:00.000Z' }];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /v1/admin/me') return route.fulfill({ json: { account_id: item(1).review_id, display_name: 'Rafael Lima', email: 'rafael@sintetico.test', profile, support_level: 'n2', state: 'active', mfa_enrolled: true } });
    if (off && url.pathname.startsWith('/v1/admin/reviews')) return route.fulfill({ status: 404, json: { code: 'platform.not_found' } });
    if (key === 'GET /v1/admin/reviews/moderation') {
      const kind = url.searchParams.get('kind');
      calls.kinds.push(kind);
      return route.fulfill({ json: { counts: { held: queue.filter((i) => i.kind === 'held').length, reported: queue.filter((i) => i.kind === 'reported').length }, items: queue.filter((i) => !kind || i.kind === kind) } });
    }
    const decided = /^POST \/v1\/admin\/reviews\/([0-9a-f-]+)\/decision$/.exec(key);
    if (decided) {
      calls.decisions.push(req.postDataJSON());
      if (calls.refuse) return route.fulfill({ status: calls.refuse, json: { detail: 'Esta avaliação mudou enquanto você decidia.' } });
      queue = queue.filter((i) => i.review_id !== decided[1]);
      return route.fulfill({ status: 204 });
    }
    if (key === 'GET /v1/admin/reviews/terms') return route.fulfill({ json: { current: versions[0], versions } });
    if (key === 'PUT /v1/admin/reviews/terms') {
      const { base_version, ...terms } = req.postDataJSON() as { base_version: number; offensive: string[]; health: string[]; spike_min: number };
      calls.saves.push({ base_version, ...terms });
      versions = [{ ...terms, version: base_version + 1, created_at: '2026-12-27T12:00:00.000Z' }, ...versions];
      return route.fulfill({ json: versions[0] });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-18T12:00:00.000Z', checks: [] } });
  });
  return calls;
}
const cards = (page: Page) => page.getByTestId('moderation-item');

test('G30 mostra retidas e denunciadas, com motivo, prazo e atraso, e filtra', async ({ page }) => {
  const calls = await api(page);
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Moderação' }).click();
  await expect(cards(page)).toHaveCount(2);
  await expect(cards(page).first()).toContainText('Retida pela triagem');
  await expect(cards(page).first()).toContainText('Dado pessoal');
  await expect(cards(page).first()).toContainText('Atrasada 1 dia');
  await expect(cards(page).nth(1)).toContainText('Kátia M. · Studio Bela, Pinheiros · Bia Lopes · nov 2026');
  await expect(cards(page).nth(1)).toContainText('A cliente fala de outro salão');
  await expect(cards(page).nth(1)).toContainText('Decidir até');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Denunciadas (1)' }).click();
  await expect(cards(page)).toHaveCount(1);
  expect(calls.kinds.at(-1)).toBe('reported');
});

test('a decisão exige motivo; a retida pode ser publicada, e a denunciada, mantida ou removida', async ({ page }) => {
  const calls = await api(page);
  await page.goto('/moderation');
  const [held, reported] = [cards(page).filter({ hasText: 'Retida' }), cards(page).filter({ hasText: 'Denunciada' })];
  await expect(held.getByRole('button')).toHaveText(['Publicar', 'Remover']);
  await expect(reported.getByRole('button')).toHaveText(['Manter', 'Remover']);
  await expect(reported.getByRole('button', { name: 'Manter' })).toBeDisabled();
  await reported.getByLabel('Motivo da decisão (obrigatório)').fill('  Opinião sobre o serviço. ');
  await reported.getByRole('button', { name: 'Manter' }).click();
  await expect(page.getByText('Avaliação mantida. Os dois lados serão avisados.')).toBeVisible();
  await expect(cards(page)).toHaveCount(1);
  expect(calls.decisions).toEqual([{ decision: 'keep', reason: 'Opinião sobre o serviço.' }]);
  await held.getByLabel('Motivo da decisão (obrigatório)').fill('Tem telefone.');
  await held.getByRole('button', { name: 'Remover' }).click();
  await expect(page.getByText('Nada para decidir')).toBeVisible();
});

for (const [status, text] of [[400, 'Escreva o motivo sem telefone, e-mail, CPF ou endereço.'], [409, 'Esta avaliação mudou enquanto você decidia.']] as const) {
  test(`recusa ${status} explica o que fazer e guarda o texto`, async ({ page }) => {
    await api(page, { refuse: status });
    await page.goto('/moderation');
    const reason = cards(page).first().getByLabel('Motivo da decisão (obrigatório)');
    await reason.fill('Ligue 11 98765-4321');
    await cards(page).first().getByRole('button', { name: 'Remover' }).click();
    await expect(cards(page).first().getByRole('alert')).toContainText(text);
    await expect(reason).toHaveValue('Ligue 11 98765-4321');
  });
}

test('G31 muda os termos e o mínimo do pico, e salva como versão nova', async ({ page }) => {
  const calls = await api(page);
  await page.goto('/moderation/terms');
  await expect(page.getByText('Versão 1 em vigor desde 2026-12-10.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Fila (2)' })).toBeVisible();
  const offensive = page.getByTestId('terms-offensive');
  await offensive.getByLabel('Novo termo ofensivo').fill('Picareta');
  await offensive.getByRole('button', { name: 'Adicionar' }).click();
  await page.getByRole('button', { name: 'Tirar o termo laudo' }).click();
  await page.getByLabel('Mínimo no dia').fill('8');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Salvar nova versão' }).click();
  await expect(page.getByText('Versão 2 em vigor desde 2026-12-27.')).toBeVisible();
  expect(calls.saves).toEqual([{ base_version: 1, offensive: ['termo', 'picareta'], health: [], spike_min: 8 }]);
  await page.getByRole('button', { name: 'Ver versões' }).click();
  await expect(page.getByRole('list', { name: 'Versões anteriores e atual' }).getByRole('listitem')).toHaveCount(2);
});

for (const [name, options] of [['com a função desligada', { off: true }], ['para outro perfil', { profile: 'sre' }]] as const) {
  test(`${name}, o menu não mostra Moderação`, async ({ page }) => {
    await api(page, options);
    await page.goto('/');
    const nav = page.getByRole('navigation', { name: 'Navegação principal' });
    await expect(nav.getByRole('link', { name: 'Visão geral' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(nav.getByRole('link', { name: 'Moderação' })).toHaveCount(0);
  });
}

test('G30 e G31 cabem num tablet', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  await api(page);
  for (const path of ['/moderation', '/moderation/terms']) {
    await page.goto(path);
    await expect(page.locator('.kv-moderation .kv-review-card').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(820);
  }
});
