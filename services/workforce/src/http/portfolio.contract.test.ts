import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { ObjectStore } from '@koovela/platform-media';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { workforcePlugin } from '../plugin.ts';

const GW = 'g'.repeat(40);

function multipartPayload(parts: Array<{ name: string; value?: string }>) {
  const boundary = '----koovela-portfolio-test';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.name}"\r\n\r\n${p.value ?? ''}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    body: Buffer.concat(chunks),
  };
}

describe('workforce — contrato de uploadPortfolioPhoto (T051)', () => {
  it('exige autenticação em POST /v1/pro/portfolio e recusa envio sem arquivo (422)', async () => {
    const app = Fastify({ logger: false });
    const store: ObjectStore = { put: async () => {} };
    await app.register(workforcePlugin, {
      gatewayToken: GW,
      store,
      cdnBaseUrl: 'https://cdn.koovela.example',
      maxBytes: 5 * 1024 * 1024,
      releaseOn: () => true,
      spaces: {
        platform: {} as never,
        tenant: () => ({} as never),
        destroy: async () => {},
      },
    });
    await app.ready();

    try {
      const unauth = await app.inject({ method: 'POST', url: '/v1/pro/portfolio' });
      expect(unauth.statusCode).toBe(401);

      const tenantId = newId();
      const mp = multipartPayload([{ name: 'consent', value: 'true' }]);
      const noFile = await app.inject({
        method: 'POST',
        url: '/v1/pro/portfolio',
        headers: {
          ...mp.headers,
          [GATEWAY_TOKEN_HEADER]: GW,
          [ACTOR_HEADER]: encodeActor({
            kind: 'staff',
            subject_id: newId(),
            session_id: newId(),
            auth_time: Math.floor(Date.now() / 1000),
            tenant_id: tenantId,
          }),
          [TENANT_HEADER]: tenantId,
          [ROLES_HEADER]: 'professional',
        },
        payload: mp.body,
      });
      expect(noFile.statusCode).toBe(422);
    } finally {
      await app.close();
    }
  });
});
