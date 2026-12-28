import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

/** Spec 020, US5 e US6: base de clientes (P11), ficha (P09) e liberação para gerentes (P26). */
const id = (n: number) => `01950000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [BIZ, BRANCH, ANA, BIA, PRO, SERVICE, MANAGER, ALERT] = [11, 12, 55, 56, 61, 71, 81, 91].map(id) as [string, string, string, string, string, string, string, string];

const client = (consumer_id: string, display_name: string, over = {}) => ({
  consumer_id, display_name, phone_masked: '+55 11 9****-4321', preferred_name: null, tags: [], last_visit_at: '2026-12-10T15:00:00.000Z', visits_12m: 4, spend_12m_cents: 45000, no_shows_12m: 1, has_active_alert: false, ...over,
});

async function api(page: Page, opts: { flag?: boolean; health?: boolean; stepUp?: boolean } = {}) {
  const calls: { key: string; query: Record<string, string>; body: Record<string, unknown> | null }[] = [];
  let confirmed = !opts.stepUp;
  let grants = ['manager.billing.view'];
  let record = {
    business_id: BIZ, consumer_id: ANA, health: false, display_name: 'Ana Souza', phone: '+55 11 98888-4321', phone_masked: '+55 11 9****-4321', email: 'ana@exemplo.test', preferred_name: null as string | null, preferred_professional_id: null, operational_note: null, tags: ['vip'],
    summary: { last_visit_at: '2026-12-10T15:00:00.000Z', visits_12m: 4, spend_12m_cents: 45000, no_shows_12m: 1, active_series: 1, package_balances: 3, reviews_count: 2, has_active_alert: true },
    history: [{ appointment_id: id(101), start_at: '2026-12-10T15:00:00.000Z', timezone: 'America/Sao_Paulo', branch_id: BRANCH, item_id: SERVICE, professional_id: PRO, state: 'CONCLUIDO', paid_cents: 12000 }],
  };
  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;
    calls.push({ key, query: Object.fromEntries(url.searchParams), body: req.postData() ? (req.postDataJSON() as Record<string, unknown>) : null });
    const stepUpRequired = { status: 403, contentType: 'application/problem+json', json: { status: 403, code: 'identity.step_up_required', detail: 'Confirme o segundo fator.' } };
    switch (key) {
      case 'GET /v1/flags': return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.care_notes': opts.flag ?? true } } });
      case 'GET /v1/tenant/businesses': return route.fulfill({ json: { items: [{ business_id: BIZ, name: 'Salão Luz', slug: 'salao-luz', vertical_code: 'hair', price_display: 'public', state: 'published' }] } });
      case 'GET /v1/tenant/branches': return route.fulfill({ json: { items: [{ branch_id: BRANCH, business_id: BIZ, name: 'Matriz', slug: 'matriz', state: 'active', timezone: 'America/Sao_Paulo' }] } });
      case 'GET /v1/tenant/professionals': return route.fulfill({ json: { items: [{ professional_id: PRO, display_name: 'Carla Dias' }], next_cursor: null } });
      case 'GET /v1/tenant/catalog/services': return route.fulfill({ json: { items: [{ service_id: SERVICE, name: 'Corte' }], next_cursor: null } });
      case 'GET /v1/tenant/consumers': {
        if (url.searchParams.get('q')) return route.fulfill({ json: { business_id: BIZ, health: false, total: 1, next_cursor: null, items: [client(BIA, 'Bia Lima')] } });
        const second = url.searchParams.has('cursor');
        return route.fulfill({ json: { business_id: BIZ, health: opts.health ?? false, total: 2, next_cursor: second ? null : 'proxima', items: [second ? client(BIA, 'Bia Lima', { spend_12m_cents: null }) : client(ANA, 'Ana Souza', { tags: ['vip'] })] } });
      }
      case 'POST /v1/tenant/consumers/export': return confirmed ? route.fulfill({ json: { filename: 'clientes.csv', csv: 'nome\nAna Souza\n', rows: 1 } }) : route.fulfill(stepUpRequired);
      case 'POST /v1/auth/step-up':
        confirmed = (req.postDataJSON() as { code: string }).code === '654321';
        return confirmed ? route.fulfill({ json: { session_id: id(1), kind: 'staff', expires_in: 300 } }) : route.fulfill({ status: 401, contentType: 'application/problem+json', json: { status: 401, code: 'identity.mfa_invalid', detail: 'Código inválido.' } });
      case `GET /v1/tenant/consumers/${ANA}/record`: return route.fulfill({ json: record });
      case `PUT /v1/tenant/consumers/${ANA}/profile`:
        record = { ...record, ...(req.postDataJSON() as object) };
        return route.fulfill({ json: record });
      case `GET /v1/tenant/consumers/${ANA}/care-alerts`:
        return route.fulfill({ json: { has_active_alert: true, items: [{ alert_id: ALERT, consumer_id: ANA, business_id: BIZ, author_id: PRO, body: 'Alergia a amônia', state: 'active', created_at: '2026-12-01T12:00:00.000Z' }] } });
      case `DELETE /v1/tenant/care-alerts/${ALERT}`: return route.fulfill({ json: { alert_id: ALERT, state: 'inactive' } });
      case `GET /v1/tenant/consumers/${ANA}/care-notes`: return route.fulfill({ status: 403, contentType: 'application/problem+json', json: { status: 403, code: 'care.read_forbidden' } });
      case 'GET /v1/tenant/care/settings':
        return route.fulfill({ json: { business_id: BIZ, notes_enabled: true, template_set_id: null, has_document: true, can_enable_notes: true, missing_document_reason: null, items: [] } });
      case 'GET /v1/tenant/team': return route.fulfill({ json: { members: [{ membership_id: MANAGER, person_id: id(5), display_name: 'Marcos Gerente', role: 'manager', branch_ids: [BRANCH], grants }], invitations: [] } });
      case `PATCH /v1/tenant/team/members/${MANAGER}`:
        if (!confirmed) return route.fulfill(stepUpRequired);
        grants = (req.postDataJSON() as { grants: string[] }).grants;
        return route.fulfill({ status: 200, json: {} });
      default: return route.fulfill({ json: {} });
    }
  });
  return { calls, of: (key: string) => calls.filter((c) => c.key === key) };
}

test('P11: lista, carrega mais, filtra e busca (axe AA)', async ({ page }) => {
  const { of } = await api(page);
  await page.goto('/clients');
  await expect(page.getByText('2 clientes')).toBeVisible();
  await expect(page.getByRole('row', { name: /Ana Souza/ })).toContainText('R$ 450,00');
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Ver mais' }).click();
  await expect(page.getByRole('row', { name: /Bia Lima/ })).toContainText('—');
  await expect(page.getByRole('row')).toHaveCount(3);

  await page.getByRole('button', { name: 'Com faltas' }).click();
  await expect.poll(() => of('GET /v1/tenant/consumers').at(-1)?.query).toMatchObject({ business_id: BIZ, min_no_shows_12m: '1' });
  await page.getByRole('searchbox', { name: 'Nome ou celular' }).fill('Bia');
  await page.getByRole('button', { name: 'Buscar' }).click();
  await expect(page.getByRole('row')).toHaveCount(2);
  expect(of('GET /v1/tenant/consumers').at(-1)?.query).toMatchObject({ q: 'Bia', min_no_shows_12m: '1' });
});

test('P11: exportar pede o segundo fator e baixa o arquivo; em saúde, a tela fala em pacientes', async ({ page }) => {
  await api(page, { stepUp: true, health: true });
  await page.goto('/clients');
  await expect(page.getByRole('heading', { name: 'Pacientes' })).toBeVisible();
  await page.getByRole('button', { name: 'Exportar CSV' }).click();
  await page.getByTestId('otp').fill('000000');
  await page.getByRole('button', { name: 'Confirmar e continuar' }).click();
  await expect(page.getByText('Código inválido.')).toBeVisible();
  await expectNoA11yViolations(page);
  await page.getByTestId('otp').fill('654321');
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Confirmar e continuar' }).click()]);
  expect(file.suggestedFilename()).toBe('clientes.csv');
  expect(await readFile(await file.path(), 'utf8')).toBe('nome\nAna Souza\n');
  await expect(page.getByTestId('step-up')).toHaveCount(0);
});

test('P09: ficha com contato, resumo, histórico, alerta e preferências (axe AA)', async ({ page }) => {
  const { of } = await api(page);
  await page.goto(`/clients/${ANA}`);
  await expect(page.getByRole('heading', { name: 'Ana Souza' })).toBeVisible();
  await expect(page.getByText('+55 11 98888-4321 · ana@exemplo.test · vip')).toBeVisible();
  await expect(page.getByRole('row', { name: /Corte/ })).toContainText('Carla Dias');
  await expectNoA11yViolations(page);

  await page.getByRole('button', { name: 'Desativar' }).click();
  await expect(page.getByText('Alergia a amônia')).toHaveCount(0);
  expect(of(`DELETE /v1/tenant/care-alerts/${ALERT}`)).toHaveLength(1);

  // A leitura das anotações é auditada: só acontece quando a aba é aberta.
  expect(of(`GET /v1/tenant/consumers/${ANA}/care-notes`)).toHaveLength(0);
  await page.getByRole('tab', { name: 'Anotações' }).click();
  await expect(page.getByText('Você não tem acesso às anotações deste cliente.')).toBeVisible();

  await page.getByLabel('Como prefere ser chamado').fill('Aninha');
  await page.getByLabel('Profissional preferido').selectOption({ label: 'Carla Dias' });
  await page.getByLabel('Etiquetas, separadas por vírgula').fill('vip, sábado, vip');
  await page.getByRole('button', { name: 'Salvar preferências' }).click();
  await expect(page.getByText('Preferências salvas.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Aninha' })).toBeVisible();
  expect(of(`PUT /v1/tenant/consumers/${ANA}/profile`)[0]?.body).toEqual({ business_id: BIZ, preferred_name: 'Aninha', preferred_professional_id: PRO, operational_note: null, tags: ['vip', 'sábado'] });
  await page.getByRole('link', { name: 'Pedir permissão para anotar' }).click();
  await expect(page).toHaveURL(new RegExp(`/clients/consent\\?consumer_id=${ANA}&consumer_name=Aninha`));
});

test('P26: liberar um gerente pede o segundo fator e mantém as outras liberações', async ({ page }) => {
  const { of } = await api(page, { stepUp: true });
  await page.goto('/settings/care-notes');
  const toggle = page.getByRole('switch', { name: 'Liberar a leitura para Marcos Gerente' });
  await toggle.click();
  await page.getByTestId('otp').fill('654321');
  await page.getByRole('button', { name: 'Confirmar e continuar' }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(of(`PATCH /v1/tenant/team/members/${MANAGER}`).at(-1)?.body).toEqual({ grants: ['manager.billing.view', 'manager.care_note.read'] });
  await expectNoA11yViolations(page);
});

test('com a flag desligada, P11, P09 e P26 ficam vazias e nada é pedido à API', async ({ page }) => {
  const { calls } = await api(page, { flag: false });
  for (const [path, code] of [['/clients', 'P11'], [`/clients/${ANA}`, 'P09'], ['/settings/care-notes', 'P26']] as const) {
    await page.goto(path);
    await expect(page.locator(`[data-screen-code="${code}"]`)).toBeVisible();
  }
  expect(calls.filter((c) => /consumers|care\//.test(c.key))).toEqual([]);
});
