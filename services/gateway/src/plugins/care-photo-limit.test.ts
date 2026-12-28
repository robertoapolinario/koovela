import { expect, it } from 'vitest';
import { buildGateway } from '../app.ts';

// Spec 020 (REQ-ANO-011): a foto da anotação vai em base64 no JSON e passa do limite padrão de 1 MiB; só essa rota aceita mais.
const photo = 'A'.repeat(6 * 1024 * 1024);
const APPT = '01950000-0000-7000-8000-000000000091';

it('a foto da anotação passa inteira pelo gateway; as outras rotas seguem com o limite padrão', async () => {
  const sent: string[] = [];
  const app = await buildGateway({
    version: 't',
    corsAllowedOrigins: [],
    probes: [],
    rateLimit: { max: 1000, windowSeconds: 60 },
    authn: { jwks: async () => ({ keys: [] }), revoked: { exists: async () => 0 } },
    core: {
      coreUrl: 'http://core:3000',
      fetch: (async (_url: URL | string, init: RequestInit = {}) => {
        sent.push(String(init.body));
        return new Response('{}', { status: 201, headers: { 'content-type': 'application/json' } });
      }) as typeof fetch,
    },
  });
  const ok = await app.inject({ method: 'POST', url: `/v1/tenant/appointments/${APPT}/care-note-photos`, payload: { content_base64: photo } });
  expect(ok.statusCode, ok.body).toBe(201);
  expect((JSON.parse(sent[0] as string) as { content_base64: string }).content_base64).toHaveLength(photo.length);

  const other = await app.inject({ method: 'POST', url: `/v1/tenant/appointments/${APPT}/care-notes`, payload: { body: photo } });
  expect(other.statusCode).toBe(413);
  expect(sent).toHaveLength(1);
  await app.close();
});
