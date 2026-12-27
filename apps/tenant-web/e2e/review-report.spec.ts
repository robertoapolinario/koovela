import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T030 (spec 016, US4): denúncia de uma avaliação na P24 (Figma 202:17208). API simulada. */
const REVIEW = '01950000-0000-7000-8000-000000000091';
const BR = '01950000-0000-7000-8000-000000000002';
const base = {
  review_id: REVIEW, rating: 2, tags: [], comment: 'Esperei 25 minutos.', author_display: 'Kátia M.', created_at: '2026-11-26T18:00:00.000Z', state: 'published', publish_at: null,
  edited: false, branch_id: BR, item_id: REVIEW, professional_id: null, reply: null, can_reply: true,
};

async function api(page: Page, review: Record<string, unknown>, refuse = false) {
  const reports: unknown[] = [];
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const key = `${req.method()} ${new URL(req.url()).pathname}`;
    if (key === 'GET /v1/flags') return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.reviews': true } } });
    if (key === 'GET /v1/tenant/reviews/settings') return route.fulfill({ status: 403, json: {} });
    if (key === 'GET /v1/tenant/reviews') {
      return route.fulfill({ json: { summary: { average: null, count_12m: 1, distribution: [5, 4, 3, 2, 1].map((rating) => ({ rating, count: rating === 2 ? 1 : 0 })) }, professionals: [], unanswered_count: 1, items: [{ ...base, ...review }], next_cursor: null } });
    }
    if (key === `POST /v1/tenant/reviews/${REVIEW}/report`) {
      reports.push(req.postDataJSON());
      if (refuse) return route.fulfill({ status: 409, json: { detail: 'A denúncia desta avaliação ainda espera a decisão.' } });
      return route.fulfill({ status: 201, json: { reason: 'unrelated', state: 'open', due_at: '2026-12-01T18:00:00.000Z', decision_note: null } });
    }
    return route.fulfill({ json: { items: [], next_cursor: null } });
  });
  return reports;
}

test('denuncia com um motivo da lista e vê o prazo; a avaliação continua na lista', async ({ page }) => {
  const reports = await api(page, { can_report: true });
  await page.goto('/reviews');
  await page.getByRole('button', { name: 'Denunciar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Denunciar avaliação' });
  await expect(dialog).toContainText('Kátia M. · 2 estrelas · 26 nov');
  await expect(dialog.getByRole('radio')).toHaveCount(6);
  await expect(dialog).toContainText('Nota baixa ou crítica ao serviço não é motivo de remoção.');
  await expect(dialog.getByRole('button', { name: 'Enviar denúncia' })).toBeDisabled();
  await expectNoA11yViolations(page);
  await dialog.getByLabel('Não tem relação com o atendimento').check();
  await dialog.getByLabel('Detalhes (opcional, até 500 caracteres)').fill(' Fala de outro salão. ');
  await dialog.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(dialog).toHaveCount(0);
  const card = page.getByTestId('team-review');
  await expect(card).toContainText('A Koovela decide até 1º dez. Até lá, continua visível.');
  await expect(card.getByRole('button', { name: 'Denunciar' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Sem resposta (1)' })).toBeVisible();
  expect(reports).toEqual([{ reason: 'unrelated', note: 'Fala de outro salão.' }]);
});

test('a recusa aparece na janela, e Cancelar volta sem denunciar', async ({ page }) => {
  await api(page, { can_report: true }, true);
  await page.goto('/reviews');
  await page.getByRole('button', { name: 'Denunciar' }).click();
  const dialog = page.getByRole('dialog', { name: 'Denunciar avaliação' });
  await dialog.getByLabel('Spam').check();
  await dialog.getByRole('button', { name: 'Enviar denúncia' }).click();
  await expect(dialog.getByRole('alert')).toContainText('ainda espera a decisão');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Denunciar' })).toBeVisible();
});

test('depois da decisão, o motivo aparece', async ({ page }) => {
  await api(page, { can_report: true, report: { reason: 'spam', state: 'rejected', due_at: '2026-12-01T18:00:00.000Z', decision_note: 'É uma opinião.' } });
  await page.goto('/reviews');
  await expect(page.getByTestId('team-review')).toContainText('A Koovela manteve a avaliação. Motivo: É uma opinião.');
});
