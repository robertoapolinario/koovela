import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const B = '01950000-0000-7000-8000-000000000001';
const BR = '01950000-0000-7000-8000-000000000002';
const SV1 = '01950000-0000-7000-8000-000000000011';
const P1 = '01950000-0000-7000-8000-000000000021';
const P2 = '01950000-0000-7000-8000-000000000022';
const SC1 = '01950000-0000-7000-8000-000000000031';
const TO1 = '01950000-0000-7000-8000-000000000041';
const RL1 = '01950000-0000-7000-8000-000000000051';

async function mockWorkforceApi(page: Page) {
  const professionals: Record<string, unknown>[] = [
    {
      professional_id: P2,
      business_id: B,
      person_id: null,
      display_name: 'Carla Colega',
      photo_url: null,
      engagement_kind: 'pj',
      state: 'active',
      recipient_state: 'pending',
      branch_ids: [BR],
      specialties: ['Coloração'],
      has_app_access: false,
    },
  ];
  const schedules: Record<string, unknown>[] = [];
  const timeOffs: Record<string, unknown>[] = [];
  const swaps: Record<string, unknown>[] = [];
  const rules: Record<string, unknown>[] = [];
  let settings: Record<string, unknown> = {
    settings_id: B,
    version_id: B,
    business_id: B,
    base: 'discounted',
    deduct_payment_fees: false,
    valid_from: '2026-12-04T12:00:00.000Z',
  };
  let profile = {
    professional_id: P1,
    display_name: 'Paula Comissão',
    photo_url: null,
    bio: 'Especialista em mechas',
    specialties: ['Mechas'],
    branch_ids: [BR],
    image_consent_at: '2026-12-04T12:00:00.000Z',
  };

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    if (key === 'GET /v1/tenant/terms') return route.fulfill({ json: { items: [] } });
    if (key === 'GET /v1/tenant/businesses') {
      return route.fulfill({ json: { items: [{ business_id: B, name: 'Salão Ágata', slug: 'salao-agata', vertical_code: 'hair', cluster: 'A', price_display: 'public', state: 'published' }] } });
    }
    if (key === 'GET /v1/tenant/branches') {
      return route.fulfill({ json: { items: [{ branch_id: BR, business_id: B, name: 'Unidade Centro', slug: 'centro', state: 'active' }] } });
    }
    if (key === `GET /v1/tenant/branches/${BR}/opening-hours`) {
      return route.fulfill({ json: { timezone: 'America/Sao_Paulo', weekly: [], exceptions: [], version: 1 } });
    }
    if (key === `GET /v1/tenant/branches/${BR}/holiday-suggestions`) {
      return route.fulfill({ json: { items: [] } });
    }
    if (key === 'GET /v1/tenant/team') return route.fulfill({ json: { members: [], invitations: [] } });
    if (key === 'GET /v1/tenant/catalog/services') {
      return route.fulfill({
        json: {
          items: [{ service_id: SV1, business_id: B, name: 'Corte Feminino', visibility: 'public', state: 'active', current_version: { duration_min: 45, price: { amount_cents: 8000, currency: 'BRL' } } }],
          next_cursor: null,
        },
      });
    }
    if (key === 'GET /v1/tenant/professionals') return route.fulfill({ json: { items: professionals, next_cursor: null } });
    if (key === 'POST /v1/tenant/professionals') {
      const body = req.postDataJSON();
      const item = {
        professional_id: P1,
        business_id: B,
        person_id: null,
        display_name: body.display_name,
        photo_url: null,
        engagement_kind: body.engagement_kind,
        state: 'active',
        recipient_state: body.engagement_kind === 'clt' ? 'split_risk' : 'pending',
        branch_ids: [BR],
        specialties: body.specialties ?? [],
        has_app_access: Boolean(body.email),
      };
      professionals.unshift(item);
      return route.fulfill({ status: 201, json: item });
    }
    if (key.startsWith('GET /v1/tenant/professionals/') && key.endsWith('/schedules')) {
      return route.fulfill({ json: { items: schedules } });
    }
    if (key.startsWith('POST /v1/tenant/professionals/') && key.endsWith('/schedules')) {
      const body = req.postDataJSON();
      const sc = { schedule_id: SC1, professional_id: P1, branch_id: body.branch_id, valid_from: body.valid_from, valid_to: null, intervals: body.intervals };
      schedules.push(sc);
      return route.fulfill({ status: 201, json: { schedule: sc, outside_opening_hours: true, branch_hours_empty: false, affected_appointments: 0 } });
    }
    if (key === 'GET /v1/tenant/time-off') return route.fulfill({ json: { items: timeOffs } });
    if (key === 'POST /v1/tenant/time-off') {
      const body = req.postDataJSON();
      const item = { time_off_id: TO1, professional_id: body.professional_id ?? P1, display_name: 'Paula Comissão', starts_at: body.starts_at, ends_at: body.ends_at, all_day: false, kind: body.kind, reason: body.reason ?? null, state: 'requested' };
      timeOffs.push(item);
      return route.fulfill({ status: 201, json: item });
    }
    if (key === `POST /v1/tenant/time-off/${TO1}/decide`) {
      timeOffs[0] = { ...(timeOffs[0] as object), state: 'approved' };
      return route.fulfill({ json: timeOffs[0] });
    }
    if (key === 'GET /v1/tenant/shift-swaps') return route.fulfill({ json: { items: swaps } });
    if (key === 'GET /v1/tenant/commission/settings') return route.fulfill({ json: { current: settings, history: [settings] } });
    if (key === 'PUT /v1/tenant/commission/settings') {
      settings = { ...settings, ...req.postDataJSON() };
      return route.fulfill({ json: settings });
    }
    if (key === 'GET /v1/tenant/commission/rules') return route.fulfill({ json: { items: rules } });
    if (key === 'POST /v1/tenant/commission/rules') {
      const body = req.postDataJSON();
      const item = { rule_id: RL1, version_id: RL1, business_id: B, level: body.level, rate_bps: body.rate_bps, valid_from: '2026-12-05T12:00:00.000Z' };
      rules.push(item);
      return route.fulfill({ status: 201, json: item });
    }
    if (key === 'POST /v1/tenant/commission/simulate') {
      return route.fulfill({
        json: {
          base: { amount_cents: 7500, currency: 'BRL' },
          commission: { amount_cents: 3000, currency: 'BRL' },
          owner_share: { amount_cents: 4500, currency: 'BRL' },
          rule_version_id: RL1,
          settings_version_id: B,
          applied_level: 'business',
          floor_applied: false,
          cap_applied: false,
        },
      });
    }
    if (key === 'GET /v1/pro/commissions') {
      return route.fulfill({
        json: {
          period: url.searchParams.get('period') ?? 'month',
          from: '2026-12-01T00:00:00.000Z',
          to: '2026-12-31T23:59:59.000Z',
          total_estimated: { amount_cents: 3000, currency: 'BRL' },
          total_confirmed: { amount_cents: 12000, currency: 'BRL' },
          entries: [
            { entry_id: RL1, appointment_id: B, kind: 'accrual', status: 'confirmed', amount: { amount_cents: 12000, currency: 'BRL' }, created_at: '2026-12-04T15:00:00.000Z' },
          ],
        },
      });
    }
    if (key === 'GET /v1/pro/profile') return route.fulfill({ json: profile });
    if (key === 'PATCH /v1/pro/profile') {
      profile = { ...profile, ...req.postDataJSON() };
      return route.fulfill({ json: profile });
    }
    if (key === 'GET /v1/onboarding/progress') {
      return route.fulfill({ json: { tenant_id: B, tenant_state: 'active', path: 'network', current_step: 'o04', continues_in_background: false } });
    }
    return route.fulfill({ json: { status: 'ok', version: 'e2e', checked_at: '2026-12-04T12:00:00.000Z', checks: [], flags: {} } });
  });
}

test('P15/P17/P16 com acessibilidade AA', async ({ page }) => {
  await mockWorkforceApi(page);

  // P15: criar colaborador agendável
  await page.goto('/team');
  await expect(page.locator('[data-screen-code="P15"]')).toBeVisible();
  await page.getByRole('button', { name: 'Cadastrar colaborador' }).click();
  await page.getByLabel('Nome de exibição').fill('Paula Comissão');
  await page.getByRole('button', { name: 'Salvar colaborador' }).click();
  await expect(page.getByTestId('professional-row')).toHaveCount(2);
  await expectNoA11yViolations(page);

  // P17: escalas e folgas
  await page.getByRole('link', { name: 'Escalas e folgas' }).click();
  await expect(page.locator('[data-screen-code="P17"]')).toBeVisible();
  await page.getByRole('button', { name: 'Salvar escala' }).click();
  await expect(page.getByTestId('schedule-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Registrar pedido / bloqueio' }).click();
  await expect(page.getByTestId('timeoff-row')).toHaveCount(1);
  await expectNoA11yViolations(page);

  // P16: comissões e simulador
  await page.getByRole('link', { name: 'Comissões' }).click();
  await expect(page.locator('[data-screen-code="P16"]')).toBeVisible();
  await page.getByRole('button', { name: 'Publicar regra' }).click();
  await expect(page.getByTestId('rule-row')).toHaveCount(1);
  await page.getByRole('button', { name: 'Simular cálculo' }).click();
  await expect(page.getByTestId('sim-result')).toContainText('Comissão:');
  await expectNoA11yViolations(page);
});

test('/pro KD3 comissões com acessibilidade AA', async ({ page }) => {
  await mockWorkforceApi(page);
  await page.goto('/pro/commissions');
  await expect(page.locator('[data-screen-code="KD3"]')).toBeVisible();
  await expect(page.getByTestId('total-confirmed')).toContainText('120,00');
  await expectNoA11yViolations(page);
});

test('/pro KD4 folgas e KD5 perfil com acessibilidade AA', async ({ page }) => {
  await mockWorkforceApi(page);
  await page.goto('/pro/time-off');
  await expect(page.locator('[data-screen-code="KD4"]')).toBeVisible();
  await expectNoA11yViolations(page);

  await page.goto('/pro/profile');
  await expect(page.locator('[data-screen-code="KD5"]')).toBeVisible();
  await expectNoA11yViolations(page);
});

test('O04 onboarding rede com dica de equipe e AA', async ({ page }) => {
  await mockWorkforceApi(page);
  await page.goto('/onboarding/o04');
  await expect(page.locator('[data-screen-code="O04"]')).toBeVisible();
  await expect(page.getByText(/cadastre seus primeiros colaboradores/i)).toBeVisible();
  await expectNoA11yViolations(page);
});
