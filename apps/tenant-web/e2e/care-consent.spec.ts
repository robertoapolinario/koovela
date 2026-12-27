import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000011';
const BR = '01950000-0000-7000-8000-000000000012';
const CONSUMER = '01950000-0000-7000-8000-000000000055';
const REQ_ID = '01950000-0000-7000-8000-000000000077';

async function mockTenantCareApi(page: Page, hasDocument: boolean) {
  let notesEnabled = false;
  let consentState: 'requested' | 'granted' | null = null;

  await page.route('**/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const key = `${req.method()} ${url.pathname}`;

    switch (key) {
      case 'GET /v1/flags':
        return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.care_notes': true } } });
      case 'GET /v1/tenant/businesses':
        return route.fulfill({ json: { items: [{ business_id: BIZ, name: 'Clínica Luz', slug: 'clinica-luz', vertical_code: 'aesthetics', price_display: 'public', state: 'published' }] } });
      case 'GET /v1/tenant/branches':
        return route.fulfill({ json: { items: [{ branch_id: BR, business_id: BIZ, name: 'Matriz', slug: 'matriz', state: 'active', timezone: 'America/Sao_Paulo' }] } });
      case 'GET /v1/tenant/care/settings':
        return route.fulfill({
          json: {
            business_id: BIZ,
            notes_enabled: notesEnabled,
            template_set_id: null,
            has_document: hasDocument,
            can_enable_notes: hasDocument,
            missing_document_reason: hasDocument ? null : 'Cadastre o CPF ou CNPJ em Configurações › Dados cadastrais para ligar as anotações de atendimento.',
            items: [
              {
                business_id: BIZ,
                business_name: 'Clínica Luz',
                vertical_code: 'aesthetics',
                health_restrictions: true,
                notes_enabled: notesEnabled,
                template_set_id: null,
                has_document: hasDocument,
                can_enable_notes: hasDocument,
                missing_document_reason: hasDocument ? null : 'Cadastre o CPF ou CNPJ em Configurações › Dados cadastrais para ligar as anotações de atendimento.',
              },
            ],
          },
        });
      case 'PUT /v1/tenant/care/settings': {
        if (!hasDocument) return route.fulfill({ status: 422, json: { code: 'care.document_required', detail: 'Cadastre documento.' } });
        const body = req.postDataJSON() as { notes_enabled?: boolean };
        notesEnabled = Boolean(body.notes_enabled);
        return route.fulfill({
          json: {
            business_id: BIZ,
            business_name: 'Clínica Luz',
            vertical_code: 'aesthetics',
            health_restrictions: true,
            notes_enabled: notesEnabled,
            template_set_id: null,
            has_document: true,
            can_enable_notes: true,
            missing_document_reason: null,
          },
        });
      }
      case 'GET /v1/tenant/care/consent-requests':
        return route.fulfill({
          json: {
            business_id: BIZ,
            consumer_id: CONSUMER,
            state: consentState,
            notes_enabled: true,
            has_document: true,
            text_version: '1',
            request_id: consentState === 'requested' ? REQ_ID : null,
          },
        });
      case 'POST /v1/tenant/care/consent-requests':
        consentState = 'requested';
        return route.fulfill({
          status: 202,
          json: {
            request_id: REQ_ID,
            business_id: BIZ,
            consumer_id: CONSUMER,
            state: 'requested',
            channel: 'counter_otp',
            text_version: '1',
            expires_at: '2026-12-08T10:00:00.000Z',
            phone_masked: '+55 11 9****-4321',
          },
        });
      case `POST /v1/tenant/care/consent-requests/${REQ_ID}/otp`: {
        const body = req.postDataJSON() as { code: string };
        if (body.code !== '654321') return route.fulfill({ status: 400, json: { code: 'identity.otp_invalid' } });
        consentState = 'granted';
        return route.fulfill({
          json: {
            consent_id: REQ_ID,
            business_id: BIZ,
            state: 'granted',
            text_version: '1',
            channel: 'counter_otp',
            decided_at: '2026-12-01T12:00:00.000Z',
          },
        });
      }
      default:
        return route.fulfill({ json: {} });
    }
  });
}

test('P26 bloqueia ligar sem documento cadastrado e liga quando há CNPJ/CPF (axe AA)', async ({ page }) => {
  await mockTenantCareApi(page, false);
  await page.goto('/settings/care-notes');
  await expect(page.getByTestId('toggle-notes-enabled')).toBeDisabled();
  await expect(page.getByTestId('link-complete-doc')).toBeVisible();
  await expectNoA11yViolations(page);

  await mockTenantCareApi(page, true);
  await page.reload();
  await expect(page.getByTestId('toggle-notes-enabled')).toBeEnabled();
  await page.getByTestId('toggle-notes-enabled').click();
  await expect(page.getByTestId('toggle-notes-enabled')).toHaveAttribute('aria-checked', 'true');
});

test('P10 envia OTP ao celular do consumidor e confirma permissão (axe AA)', async ({ page }) => {
  await mockTenantCareApi(page, true);
  await page.goto(`/clients/consent?consumer_id=${CONSUMER}&consumer_name=Ana`);

  await page.getByTestId('btn-send-otp').click();
  await expect(page.getByText(/\+55 11 9\*\*\*\*-4321/)).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('otp').fill('654321');
  await page.getByTestId('btn-confirm-otp').click();
  await expect(page.getByText('Permissão confirmada pelo cliente.')).toBeVisible();
});
