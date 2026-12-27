import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T009 (spec 016, US1): da central de avisos ao envio, em até 20 s, com teclado e axe AA. */
const APPT = '01950000-0000-7000-8000-000000000091';
const TAGS = ['result', 'punctuality', 'service', 'ambience', 'hygiene', 'fair_price'];

const appt = {
  appointment_id: APPT,
  item_kind: 'combo',
  state: 'CONCLUIDO',
  business: { name: 'Studio Bela', slug: 'studio-bela' },
  branch: { name: 'Pinheiros', address_full: null, neighborhood: 'Pinheiros', geo_point: null },
  service_name: 'Corte + Escova',
  professional: { professional_id: APPT, display_name: 'Júlia Ramos' },
  start_at: '2026-11-28T13:00:00.000Z',
  end_at: '2026-11-28T14:30:00.000Z',
  timezone: 'America/Sao_Paulo',
  hold_expires_at: null,
  rescheduled_from_id: null,
  price: { amount_cents: 8000, currency: 'BRL' },
  allowed_actions: [],
  policy_consequences: null,
};
type Review = Record<string, unknown> & { comment: string | null };
const fresh = { can_review: true, can_edit: false, blocked_reason: null, closes_at: '2026-12-12T14:30:00.000Z', visibility: 'public', available_tags: TAGS, author_preview: 'Ana S.', review: null as Review | null };

/** API simulada que guarda a avaliação, como a de verdade. */
async function api(page: Page, over: Partial<typeof fresh> = {}, status = 200) {
  const state = { ...fresh, ...over };
  const calls: { method: string; body: Record<string, unknown> | null; key: string | undefined }[] = [];
  await page.context().route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === `/v1/consumer/appointments/${APPT}/review`) {
      if (status !== 200) return route.fulfill({ status, json: { code: 'platform.not_found' } });
      const method = req.method();
      if (method === 'GET') return route.fulfill({ json: state });
      calls.push({ method, body: method === 'DELETE' ? null : (req.postDataJSON() as Record<string, unknown>), key: req.headers()['idempotency-key'] });
      if (method === 'DELETE') {
        Object.assign(state, { review: null, can_edit: false, blocked_reason: 'review.already_reviewed' });
        return route.fulfill({ status: 204 });
      }
      const review = { review_id: APPT, author_display: 'Ana S.', state: 'scheduled', publish_at: null, editable_until: '2026-12-12T14:30:00.000Z', edited: method === 'PATCH', ...(req.postDataJSON() as Review) };
      Object.assign(state, { review, can_review: false, can_edit: true, blocked_reason: 'review.already_reviewed' });
      return route.fulfill({ status: method === 'POST' ? 201 : 200, json: review });
    }
    if (pathname === `/v1/consumer/appointments/${APPT}`) return route.fulfill({ json: appt });
    if (pathname === '/v1/consumer/inbox') {
      return route.fulfill({
        json: { items: [{ inbox_item_id: APPT, type_code: 'review_request', title: 'Como foi o atendimento? — Studio Bela', body: 'Conte como foi.', manage_url: `/avaliar/${APPT}`, created_at: '2026-11-28T16:30:00.000Z', read_at: null }], next_cursor: null },
      });
    }
    return route.fulfill({ json: { items: [] } });
  });
  return calls;
}
const dialog = (page: Page) => page.getByRole('dialog');

test('do aviso ao envio em menos de 20 s: nota, destaques e comentário, com axe AA', async ({ page }) => {
  const calls = await api(page);
  await page.goto('/avisos');
  const started = Date.now();
  await page.getByRole('link', { name: 'Avaliar atendimento' }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Como foi com Júlia?' })).toBeVisible();
  await expect(dialog(page)).toContainText('Corte + Escova · sábado, 28 nov');
  await expect(dialog(page).getByRole('button', { name: 'Enviar avaliação' })).toBeDisabled();
  await dialog(page).getByRole('radio', { name: '4 estrelas' }).check();
  await expect(dialog(page)).toContainText('Muito bom!');
  await dialog(page).getByRole('button', { name: 'Resultado' }).click();
  await dialog(page).getByRole('button', { name: 'Pontualidade' }).click();
  await dialog(page).getByLabel('Comentário (opcional)').fill('Amei o corte!');
  await expectNoA11yViolations(page);
  await dialog(page).getByRole('button', { name: 'Enviar avaliação' }).click();
  await expect(dialog(page).getByRole('heading', { name: 'Avaliação enviada. Obrigado!' })).toBeVisible();
  expect(Date.now() - started).toBeLessThan(20_000);
  expect(calls).toHaveLength(1);
  expect(calls[0]).toMatchObject({ method: 'POST', body: { rating: 4, tags: ['result', 'punctuality'], comment: 'Amei o corte!', show_first_name: true } });
  expect(calls[0]?.key).toBeTruthy();
});

test('avisa que a avaliação é pública, como o nome aparece e para não incluir dados pessoais', async ({ page }) => {
  await api(page);
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page)).toContainText('aparece na página do estabelecimento Studio Bela como “Ana S.”');
  await expect(dialog(page).getByLabel('Comentário (opcional)')).toHaveAccessibleDescription(/Não inclua dados pessoais nem de saúde/);
  await dialog(page).getByRole('switch', { name: 'Mostrar meu primeiro nome' }).click();
  await expect(dialog(page)).toContainText('como “cliente Koovela”');
});

test('em saúde, a tela diz que só a equipe vê e não oferece "Preço justo"', async ({ page }) => {
  await api(page, { visibility: 'private', available_tags: TAGS.filter((tag) => tag !== 'fair_price') });
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page)).toContainText('Só a equipe do estabelecimento Studio Bela vê esta avaliação');
  await expect(dialog(page).getByRole('button', { name: 'Higiene' })).toBeVisible();
  await expect(dialog(page).getByRole('button', { name: 'Preço justo' })).toHaveCount(0);
});

test('só com o teclado: escolhe a nota pelas setas, envia, reabre, edita e remove', async ({ page }) => {
  const calls = await api(page);
  await page.goto(`/avaliar/${APPT}`);
  await dialog(page).getByRole('radio', { name: '1 estrela', exact: true }).focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(dialog(page)).toContainText('Regular');
  await dialog(page).getByRole('button', { name: 'Enviar avaliação' }).press('Enter');
  await expect(dialog(page)).toContainText('Avaliação enviada');

  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page).getByRole('radio', { name: '3 estrelas' })).toBeChecked();
  await expect(dialog(page)).toContainText('Você pode editar até');
  await dialog(page).getByRole('radio', { name: '5 estrelas' }).check();
  await dialog(page).getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(dialog(page)).toContainText('Alterações salvas.');

  await page.goto(`/avaliar/${APPT}`);
  await dialog(page).getByRole('button', { name: 'Remover avaliação' }).click();
  await expect(dialog(page)).toContainText('não poderá ser avaliado de novo');
  await expectNoA11yViolations(page);
  await dialog(page).getByRole('button', { name: 'Sim, remover' }).click();
  await expect(dialog(page)).toContainText('Avaliação removida.');
  expect(calls.map((c) => [c.method, c.body?.rating])).toEqual([['POST', 3], ['PATCH', 5], ['DELETE', undefined]]);
});

test('Esc fecha a janela e volta aos agendamentos', async ({ page }) => {
  await api(page);
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page).getByRole('heading', { name: 'Como foi com Júlia?' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/appointments$/);
});

test('o prazo encerrado e a função desligada fecham a tela sem formulário', async ({ page }) => {
  await api(page, { can_review: false, blocked_reason: 'review.window_closed' as never });
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page)).toContainText('O prazo para avaliar ou editar é de 14 dias');
  await expect(dialog(page).getByRole('radio')).toHaveCount(0);
  await page.context().unrouteAll();
  await api(page, {}, 404);
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page)).toContainText('Avaliação indisponível');
});

test('quem avaliou lê a resposta do estabelecimento na própria avaliação, mesmo sem poder editar (US3)', async ({ page }) => {
  const review = { review_id: APPT, rating: 3, tags: [], comment: 'Bom', show_first_name: true, author_display: 'Ana S.', state: 'private', publish_at: null, editable_until: '2026-12-12T14:30:00.000Z', edited: false };
  await api(page, { can_review: false, blocked_reason: 'review.already_reviewed' as never, visibility: 'private', review, reply: { body: 'Obrigada pela visita!' } } as never);
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page).getByTestId('review-reply')).toContainText('Resposta do estabelecimento');
  await expect(dialog(page).getByTestId('review-reply')).toContainText('Obrigada pela visita!');
  await expectNoA11yViolations(page);
});

for (const [name, status, visible] of [['ligada', 200, 1], ['desligada', 404, 0]] as const) {
  test(`com a função ${name}, o detalhe do atendimento concluído ${visible ? 'oferece' : 'não oferece'} a avaliação`, async ({ page }) => {
    await api(page, {}, status);
    await page.goto(`/appointments/${APPT}`);
    await expect(page.getByRole('heading', { name: 'Corte + Escova' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('link', { name: 'Avaliar atendimento' })).toHaveCount(visible);
  });
}

test('quem é da equipe do estabelecimento lê o motivo, sem formulário (US5)', async ({ page }) => {
  await api(page, { can_review: false, blocked_reason: 'review.staff_member' as never });
  await page.goto(`/avaliar/${APPT}`);
  await expect(dialog(page)).toContainText('Quem trabalha no estabelecimento não pode avaliar os atendimentos dele.');
  await expect(dialog(page).getByRole('radio')).toHaveCount(0);
  await expectNoA11yViolations(page);
});
