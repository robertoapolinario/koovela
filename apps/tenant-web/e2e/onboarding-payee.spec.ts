import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/**
 * T018 / T019 / T080 (spec 012 US1): cadastro de recebedor e verificação, ligados à API.
 * - O05: /onboarding/payee (estabelecimento)
 * - KD7: /pro/profile/payee (colaborador)
 */
const BUSINESS_ID = '01950000-0000-7000-8000-000000000011';
const PRO_ID = '01950000-0000-7000-8000-000000000021';

interface Reply {
  readonly status: number;
  readonly json: unknown;
}
interface Payee {
  readonly id: string;
  readonly level: 'business' | 'professional';
  readonly owner_ref: string;
  readonly state: string;
  readonly reject_reason: string | null;
}

/** API com estado: o recebedor só aparece na listagem depois de cadastrado. */
async function mockApi(page: Page, opts: { readonly existing?: Payee; readonly reply?: Reply } = {}) {
  const payees: Payee[] = opts.existing ? [opts.existing] : [];
  const writes: { readonly path: string; readonly body: Record<string, unknown> }[] = [];
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (pathname === '/v1/tenant/businesses') {
      return route.fulfill({ json: { items: [{ business_id: BUSINESS_ID, name: 'Studio', slug: 'studio', state: 'published' }] } });
    }
    if (pathname === '/v1/tenant/branches') return route.fulfill({ json: { items: [] } });
    if (pathname === '/v1/pro/profile') {
      return route.fulfill({
        json: { professional_id: PRO_ID, display_name: 'Camila Souza', photo_url: null, bio: '', specialties: [], branch_ids: [], image_consent_at: null },
      });
    }
    if (pathname.startsWith('/v1/tenant/payees') && req.method() !== 'GET') {
      const body = req.postDataJSON() as Record<string, unknown>;
      writes.push({ path: pathname, body });
      if (opts.reply) return route.fulfill(opts.reply);
      if (pathname === '/v1/tenant/payees') {
        payees.push({
          id: 'payee_1',
          level: body['level'] as Payee['level'],
          owner_ref: String(body['owner_ref']),
          state: 'under_review',
          reject_reason: null,
        });
        return route.fulfill({ status: 201, json: { payee_id: 'payee_1', state: 'under_review', psp_recipient_ref: 'rcpt_1' } });
      }
      return route.fulfill({ status: 200, json: { payee_id: 'payee_1', state: 'under_review' } });
    }
    if (pathname === '/v1/tenant/payees') return route.fulfill({ json: { items: payees } });
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-11-30T12:00:00.000Z', checks: [], flags: {} } });
  });
  return writes;
}

async function fillBank(page: Page) {
  await page.getByLabel('Banco (código)').fill('341');
  await page.getByLabel('Agência').fill('1234');
  await page.getByLabel('Conta', { exact: true }).fill('56789');
  await page.getByLabel('Dígito').fill('0');
}
const BANK = { bank_code: '341', branch: '1234', account: '56789', account_digit: '0', type: 'checking' };

const SCREENS = [
  {
    code: 'O05',
    path: '/onboarding/payee',
    heading: 'Recebedor do estabelecimento',
    level: 'business',
    owner: BUSINESS_ID,
    holderKind: 'pj',
    name: 'Studio Ltda',
    document: '11222333000181',
  },
  {
    code: 'KD7',
    path: '/pro/profile/payee',
    heading: 'Recebedor para comissão via split',
    level: 'professional',
    owner: PRO_ID,
    holderKind: 'pf',
    name: 'Camila Souza',
    document: '12345678909',
  },
] as const;

for (const s of SCREENS) {
  test(`${s.code}: formulário vazio avisa e não chama a API; preenchido cadastra e mostra a situação (axe AA)`, async ({ page }) => {
    const writes = await mockApi(page);
    await page.goto(s.path);
    await expect(page.locator(`[data-screen-code="${s.code}"]`)).toBeVisible();
    await expect(page.getByRole('heading', { name: s.heading })).toBeVisible();
    await expectNoA11yViolations(page);

    await page.getByRole('button', { name: 'Salvar recebedor' }).click();
    await expect(page.getByRole('alert')).toContainText('Preencha todos os campos');
    await expect(page.getByRole('status').filter({ hasText: 'verificação' })).toHaveCount(0);
    expect(writes).toEqual([]);

    await page.getByLabel('Nome ou Razão Social').fill(s.name);
    await page.getByLabel('CPF ou CNPJ').fill(s.document);
    await fillBank(page);
    await page.getByRole('button', { name: 'Salvar recebedor' }).click();

    await expect(page.getByRole('status').filter({ hasText: 'enviado para verificação' })).toBeVisible();
    await expect(page.getByTestId('payee-state')).toHaveText('Em análise');
    expect(writes).toEqual([
      {
        path: '/v1/tenant/payees',
        body: {
          level: s.level,
          owner_ref: s.owner,
          holder_kind: s.holderKind,
          holder_name: s.name,
          holder_document: s.document,
          bank_account: BANK,
        },
      },
    ]);
    await expectNoA11yViolations(page);
  });

  test(`${s.code}: recusa da API mostra o motivo e nenhum sucesso`, async ({ page }) => {
    await mockApi(page, { reply: { status: 422, json: { code: 'payments.payee_invalid', detail: 'Documento inválido.' } } });
    await page.goto(s.path);
    await page.getByLabel('Nome ou Razão Social').fill(s.name);
    await page.getByLabel('CPF ou CNPJ').fill(s.document);
    await fillBank(page);
    await page.getByRole('button', { name: 'Salvar recebedor' }).click();
    await expect(page.getByRole('alert')).toContainText('Documento inválido.');
    await expect(page.getByRole('status').filter({ hasText: 'verificação' })).toHaveCount(0);
    await expect(page.getByTestId('payee-state')).toHaveCount(0);
  });
}

test('O05: recebedor recusado mostra o motivo, e a troca de conta usa a rota própria', async ({ page }) => {
  const writes = await mockApi(page, {
    existing: { id: 'payee_9', level: 'business', owner_ref: BUSINESS_ID, state: 'rejected', reject_reason: 'Documento ilegível' },
  });
  await page.goto('/onboarding/payee');
  await expect(page.getByTestId('payee-state')).toHaveText('Recusado');
  await expect(page.getByTestId('payee-reject-reason')).toContainText('Documento ilegível');
  await fillBank(page);
  await page.getByRole('button', { name: 'Atualizar conta bancária' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Nova conta bancária enviada' })).toBeVisible();
  expect(writes).toEqual([{ path: '/v1/tenant/payees/payee_9/bank-account', body: { bank_account: BANK } }]);
});

test('KD7: troca de conta sem autenticação recente pede novo login', async ({ page }) => {
  await mockApi(page, {
    existing: { id: 'payee_8', level: 'professional', owner_ref: PRO_ID, state: 'active', reject_reason: null },
    reply: { status: 403, json: { code: 'identity.step_up_required' } },
  });
  await page.goto('/pro/profile/payee');
  await expect(page.getByTestId('payee-state')).toHaveText('Ativo');
  await fillBank(page);
  await page.getByRole('button', { name: 'Atualizar conta bancária' }).click();
  await expect(page.getByRole('alert')).toContainText('segundo fator');
});
