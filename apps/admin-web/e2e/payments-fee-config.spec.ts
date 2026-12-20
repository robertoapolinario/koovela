import { expect, test, type Page } from '@playwright/test';
import type { FeeConfigVersion } from '@koovela/sdk/payments';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** T013 / T071 — G26 (Figma 160:3302): taxas da Koovela com dupla aprovação e acessibilidade. */
type FeeVersion = FeeConfigVersion;

const ADMIN_A = '0194f3a1-0000-7000-8000-0000000000a1';
const ADMIN_B = '0194f3a1-0000-7000-8000-0000000000b2';

async function mockFeeApi(
  page: Page,
  state: {
    versions: FeeVersion[];
    approveErrorCode?: string | undefined;
    proposals: Record<string, unknown>[];
  },
) {
  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method();

    if (url.pathname === '/v1/admin/me') {
      return route.fulfill({
        json: {
          account_id: ADMIN_A,
          display_name: 'Ana FinOps',
          email: 'finops@exemplo.test',
          profile: 'finance_ops',
          support_level: null,
          state: 'active',
          mfa_enrolled: true,
        },
      });
    }

    if (url.pathname === '/v1/admin/payments/fee-config' && method === 'GET') {
      const active =
        state.versions.find(
          (v) => v.status === 'approved' && new Date(v.valid_from).getTime() <= Date.now(),
        ) ?? null;
      return route.fulfill({ json: { active, versions: state.versions } });
    }

    if (url.pathname === '/v1/admin/payments/fee-config' && method === 'PUT') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      state.proposals.push(body);
      const created: FeeVersion = {
        id: `fcv_e2e_${state.versions.length + 1}`,
        take_rate_bps: Number(body.take_rate_bps),
        booking_fee_cents: Number(body.booking_fee_cents),
        idle_fee_bps: Number(body.idle_fee_bps),
        valid_from: String(body.valid_from),
        approved_by_first: ADMIN_A,
        approved_by_second: null,
        status: 'pending_approval',
        created_at: new Date().toISOString(),
      };
      state.versions = [created, ...state.versions];
      return route.fulfill({ status: 200, json: created });
    }

    const approveMatch = /^\/v1\/admin\/payments\/fee-config\/([^/]+)\/approve$/.exec(url.pathname);
    if (approveMatch && method === 'POST') {
      if (state.approveErrorCode) {
        return route.fulfill({
          status: 409,
          contentType: 'application/problem+json',
          json: {
            code: state.approveErrorCode,
            title: 'Aprovação dupla exige outro operador',
            detail: 'Quem criou a versão não pode aprová-la.',
          },
        });
      }
      const id = approveMatch[1]!;
      const idx = state.versions.findIndex((v) => v.id === id);
      const updated: FeeVersion = {
        ...state.versions[idx]!,
        approved_by_second: ADMIN_B,
        status: 'approved',
      };
      state.versions[idx] = updated;
      return route.fulfill({ status: 200, json: updated });
    }

    return route.fulfill({
      json: { status: 'ok', version: 'e2e', checked_at: new Date().toISOString(), checks: [] },
    });
  });
}

test('G26: exibe campos vazios de propósito, publica nova versão, bloqueia mesmo ator e aprova com segundo ator', async ({
  page,
}) => {
  const state: {
    versions: FeeVersion[];
    approveErrorCode?: string | undefined;
    proposals: Record<string, unknown>[];
  } = {
    versions: [
      {
        id: 'fcv_v1_active',
        take_rate_bps: 500,
        booking_fee_cents: 100,
        idle_fee_bps: 200,
        valid_from: '2026-01-01T00:00:00.000Z',
        approved_by_first: ADMIN_A,
        approved_by_second: ADMIN_B,
        status: 'approved',
        created_at: '2026-01-01T00:00:00.000Z',
      },
    ],
    proposals: [],
  };

  await mockFeeApi(page, state);
  await page.goto('/payments/fee-config');

  await expect(page.locator('[data-screen-code="G26"]')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Taxas da Koovela' })).toBeVisible();
  await expect(
    page.getByText(
      'Quem criou a versão não pode aprová-la. Os valores ficam vazios aqui de propósito: vêm da configuração vigente.',
    ),
  ).toBeVisible();

  // Campos começam vazios de propósito (sem padrão hardcoded)
  await expect(page.getByLabel('Take rate (bps)')).toHaveValue('');
  await expect(page.getByLabel('Taxa por agendamento (centavos)')).toHaveValue('');
  await expect(page.getByLabel('Taxa do horário ocioso (bps)')).toHaveValue('');

  await expectNoA11yViolations(page);

  // Publicar nova versão
  await page.getByLabel('Take rate (bps)').fill('650');
  await page.getByLabel('Taxa por agendamento (centavos)').fill('150');
  await page.getByLabel('Taxa do horário ocioso (bps)').fill('250');
  await page.getByLabel('Vigente a partir de').fill('2026-12-25T10:00');
  await page.getByRole('button', { name: 'Publicar para aprovação' }).click();

  await expect(page.getByText('Versão publicada e aguardando segunda aprovação.')).toBeVisible();
  await expect(page.getByText('Aguardando segunda aprovação', { exact: true })).toBeVisible();
  expect(state.proposals).toHaveLength(1);
  expect(state.proposals[0]).toMatchObject({
    take_rate_bps: 650,
    booking_fee_cents: 150,
    idle_fee_bps: 250,
  });

  // Mesmo ator tentando aprovar -> exibe erro claro
  state.approveErrorCode = 'payments.dual_approval_same_actor';
  await page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(page.getByRole('alert')).toContainText('Quem criou a versão não pode aprová-la.');

  // Segundo ator aprova -> sucesso e botão Aprovar desaparece
  state.approveErrorCode = undefined;
  await page.getByRole('button', { name: 'Aprovar' }).click();
  await expect(page.getByText('Versão aprovada com sucesso.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aprovar' })).toHaveCount(0);
  await expectNoA11yViolations(page);
});
