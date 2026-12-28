import { act, fireEvent, renderRouter, screen } from 'expo-router/testing-library';

jest.mock('expo-secure-store', () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
  setItemAsync: jest.fn(async () => undefined),
  getItemAsync: jest.fn(async () => null),
  deleteItemAsync: jest.fn(async () => undefined),
}));

const APPT = '01950000-0000-7000-8000-000000000091';
const BIZ = '01950000-0000-7000-8000-000000000001';
const CONS = '01950000-0000-7000-8000-000000000002';
const PRO = '01950000-0000-7000-8000-000000000003';
const BR = '01950000-0000-7000-8000-000000000004';
const NOTE = '01950000-0000-7000-8000-0000000000aa';

it('K02 exibe aviso fixo, escolhe modelo e salva anotação rapidamente (T017)', async () => {
  const startedAt = Date.now();
  let savedBody: Record<string, unknown> | undefined;

  global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(String(url));
    if (u.pathname === '/v1/tenant/care/templates') {
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          items: [
            {
              template_id: 'tpl-health-v1',
              vertical_code: 'health',
              version: '1',
              title: 'Evolução e conduta',
              body_hint: 'Evolução do atendimento',
            },
          ],
        }),
      } as unknown as Response;
    }
    if (u.pathname === `/v1/tenant/consumers/${CONS}/care-notes`) {
      return {
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({ items: [] }),
      } as unknown as Response;
    }
    if (u.pathname === `/v1/tenant/appointments/${APPT}/care-notes`) {
      savedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      return {
        status: 201,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          note_id: NOTE,
          business_id: BIZ,
          branch_id: BR,
          appointment_id: APPT,
          holder_consumer_id: CONS,
          author_professional_id: PRO,
          template_id: 'tpl-health-v1',
          state: 'saved',
          body: String(savedBody?.body ?? ''),
          version_count: 1,
          saved_at: new Date().toISOString(),
          editable_until: new Date(Date.now() + 86_400_000).toISOString(),
          photos: [],
          addenda: [],
        }),
      } as unknown as Response;
    }
    return {
      status: 200,
      headers: new Headers({ 'content-type': 'application/json' }),
      json: async () => ({}),
    } as unknown as Response;
  }) as unknown as typeof fetch;

  await renderRouter('app', {
    initialUrl: `/agenda/care-note?appointment_id=${APPT}&consumer_id=${CONS}&business_id=${BIZ}`,
  });

  expect(await screen.findByTestId('k02-warning')).toHaveTextContent('Esta anotação não substitui o prontuário.');
  const tpl = await screen.findByTestId('k02-template-tpl-health-v1');
  await act(async () => {
    await fireEvent.press(tpl);
    fireEvent.changeText(screen.getByTestId('k02-body-input'), 'Paciente estável.');
  });
  await act(async () => {
    await fireEvent.press(screen.getByTestId('k02-save-btn'));
  });

  expect(await screen.findByTestId('k02-notice')).toHaveTextContent('Anotação salva.');
  expect(savedBody?.template_id).toBe('tpl-health-v1');
  expect(savedBody?.body).toBe('Paciente estável.');
  expect(Date.now() - startedAt).toBeLessThan(120_000);
});
