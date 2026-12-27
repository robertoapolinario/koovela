import { expect, test, type Page } from '@playwright/test';
import { expectNoA11yViolations } from '@koovela/testing/a11y';

const BIZ = '01950000-0000-7000-8000-000000000011';
const TOKEN = 'tok_unica_w31_consentimento_000000000000001';

async function mockConsentApi(page: Page, initialState: 'requested' | 'granted' = 'requested') {
  let state: 'requested' | 'granted' | 'refused' | 'revoked' = initialState;
  let linkUsed = false;

  await page.route('**://api.koovela.localhost*/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();

    if (url.pathname === '/v1/flags') {
      return route.fulfill({ json: { version: 'e2e', flags: { 'engagement.care_notes': true } } });
    }
    if (url.pathname === `/v1/a/care-consent/${TOKEN}` && method === 'GET') {
      if (linkUsed) return route.fulfill({ status: 404, json: { code: 'care.consent_link_not_found' } });
      return route.fulfill({
        json: {
          business_id: BIZ,
          business_name: 'Studio Bela',
          person_type: 'individual',
          document_formatted: 'CPF ***.456.789-**',
          state,
          text_version: '1',
          consent_text: 'Quem pede. Studio Bela, CPF ***.456.789-**, pede sua permissão para registrar anotações.',
          expires_at: '2026-12-08T10:00:00.000Z',
        },
      });
    }
    if (url.pathname === `/v1/a/care-consent/${TOKEN}/decision` && method === 'POST') {
      if (linkUsed) return route.fulfill({ status: 404, json: { code: 'care.consent_link_not_found' } });
      const body = req.postDataJSON() as { decision: 'grant' | 'refuse'; text_version: string };
      linkUsed = true;
      state = body.decision === 'grant' ? 'granted' : 'refused';
      return route.fulfill({
        json: {
          consent_id: '01950000-0000-7000-8000-000000000099',
          business_id: BIZ,
          state,
          text_version: body.text_version,
          channel: 'notice_link',
          decided_at: '2026-12-01T12:00:00.000Z',
        },
      });
    }
    if (url.pathname === '/v1/consumer/care-consents' && method === 'GET') {
      return route.fulfill({
        json: {
          items: [
            {
              business_id: BIZ,
              business_name: 'Studio Bela',
              person_type: 'individual',
              document_formatted: 'CPF ***.456.789-**',
              state,
              text_version: '1',
              consent_text: 'Quem pede. Studio Bela, CPF ***.456.789-**, pede sua permissão para registrar anotações.',
              requires_reconsent: false,
              channel: 'web',
              granted_at: state === 'granted' ? '2026-12-01T12:00:00.000Z' : null,
            },
          ],
          current_text: { version: '1', title: 'Permissão', body: 'Texto', broadens_use: false },
        },
      });
    }
    if (url.pathname === `/v1/consumer/care-consents/${BIZ}` && method === 'PUT') {
      const body = req.postDataJSON() as { decision: 'grant' | 'refuse' | 'revoke'; text_version: string };
      state = body.decision === 'grant' ? 'granted' : body.decision === 'revoke' ? 'revoked' : 'refused';
      return route.fulfill({
        json: {
          consent_id: '01950000-0000-7000-8000-000000000099',
          business_id: BIZ,
          state,
          text_version: body.text_version,
          channel: 'web',
          decided_at: '2026-12-01T12:00:00.000Z',
        },
      });
    }
    return route.fulfill({ json: { status: 'ok' } });
  });
}

test('W31 link de uso único exibe CPF mascarado, aceita uma vez, rejeita reutilização e passa axe AA', async ({ page }) => {
  await mockConsentApi(page, 'requested');
  await page.goto(`/a/consentimento/${TOKEN}`);

  await expect(page.getByRole('heading', { name: 'Studio Bela pode anotar sobre seus atendimentos?' })).toBeVisible();
  await expectNoA11yViolations(page);

  await page.getByTestId('toggle-full-text').click();
  await expect(page.getByTestId('full-consent-text')).toContainText('CPF ***.456.789-**');

  await page.getByTestId('btn-grant').click();
  await expect(page.getByTestId('consent-outcome-granted')).toBeVisible();

  await page.reload();
  await expect(page.getByTestId('consent-link-invalid')).toBeVisible();
});

test('W32 perfil lista consentimentos, permite revogar e reativar com axe AA', async ({ page }) => {
  await mockConsentApi(page, 'granted');
  await page.goto('/perfil/anotacoes');

  await expect(page.getByRole('heading', { name: 'Anotações sobre mim' })).toBeVisible();
  await expect(page.getByTestId(`consent-card-${BIZ}`)).toContainText('Permitido');
  await expectNoA11yViolations(page);

  await page.getByTestId(`revoke-${BIZ}`).click();
  await expect(page.getByTestId(`consent-card-${BIZ}`)).toContainText('Permissão retirada');

  await page.getByTestId(`grant-${BIZ}`).click();
  await expect(page.getByTestId(`consent-card-${BIZ}`)).toContainText('Permitido');
});
