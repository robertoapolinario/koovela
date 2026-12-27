import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T027 e T029 (spec 016, US4): o autor sabe por que a avaliação foi retida ou removida, e pode corrigir (W18, Figma 50:737). */
const APPT = '01950000-0000-7000-8000-000000000091';
const appt = {
  appointment_id: APPT, item_kind: 'service', state: 'CONCLUIDO', business: { name: 'Studio Bela', slug: 'studio-bela' }, branch: { name: 'Pinheiros', address_full: null, neighborhood: null, geo_point: null },
  service_name: 'Corte', professional: { professional_id: APPT, display_name: 'Júlia Ramos' }, start_at: '2026-11-28T13:00:00.000Z', end_at: '2026-11-28T14:30:00.000Z', timezone: 'America/Sao_Paulo',
  hold_expires_at: null, rescheduled_from_id: null, price: { amount_cents: 8000, currency: 'BRL' }, allowed_actions: [], policy_consequences: null,
};
const mine = { review_id: APPT, rating: 2, tags: [], comment: 'Liguem 11 98765-4321', show_first_name: true, author_display: 'Ana S.', state: 'held', publish_at: null, editable_until: '2026-12-12T14:30:00.000Z', edited: false };
const context = { can_review: false, can_edit: true, blocked_reason: 'review.already_reviewed', closes_at: '2026-12-12T14:30:00.000Z', visibility: 'public', available_tags: ['result'], author_preview: 'Ana S.', review: mine };

async function open(page: Page, first: object, afterWrite?: object, response: object = mine) {
  let current = first;
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === `/v1/consumer/appointments/${APPT}`) return route.fulfill({ json: appt });
    if (pathname !== `/v1/consumer/appointments/${APPT}/review`) return route.fulfill({ json: { items: [] } });
    if (req.method() === 'GET') return route.fulfill({ json: current });
    current = afterWrite ?? current;
    return route.fulfill({ status: req.method() === 'POST' ? 201 : 200, json: response });
  });
  await page.goto(`/avaliar/${APPT}`);
  return page.getByRole('dialog');
}

test('retida no envio: a janela continua aberta, com o motivo e o caminho para corrigir', async ({ page }) => {
  const dialog = await open(page, { ...context, can_review: true, can_edit: false, blocked_reason: null, review: null }, { ...context, moderation: { status: 'held', reason: 'personal_data' } });
  await dialog.getByRole('radio', { name: '2 estrelas' }).check();
  await dialog.getByLabel('Comentário (opcional)').fill('Liguem 11 98765-4321');
  await dialog.getByRole('button', { name: 'Enviar avaliação' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Sua avaliação está em análise');
  await expect(dialog.getByRole('alert')).toContainText('telefone, e-mail, CPF ou endereço. Você pode corrigir o texto agora ou esperar a decisão.');
  await expect(dialog.getByRole('button', { name: 'Salvar alterações' })).toBeEnabled();
  await expectNoA11yViolations(page);
});

test('removida pela moderação: mostra o motivo escrito e deixa corrigir e reenviar', async ({ page }) => {
  const dialog = await open(page, { ...context, review: { ...mine, state: 'removed' }, moderation: { status: 'removed', note: 'Tem um telefone.' } }, undefined, { ...mine, state: 'scheduled' });
  await expect(dialog.getByRole('alert')).toContainText('Motivo: Tem um telefone. Corrija o comentário para enviar de novo.');
  await expect(dialog.getByRole('button', { name: 'Remover avaliação' })).toHaveCount(0);
  await dialog.getByLabel('Comentário (opcional)').fill('Demorou');
  await dialog.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(dialog.getByRole('heading', { name: 'Alterações salvas.' })).toBeVisible();
});
