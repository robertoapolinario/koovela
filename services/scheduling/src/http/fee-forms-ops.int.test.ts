import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER } from '@koovela/platform-tenancy';
import { GW_TOKEN, startSchedulingEnv, SVC_TOKEN, type SchedulingEnv } from '../__tests__/scheduling-env.ts';
import { testNoteCrypto } from '../crypto.ts';
import { schedulingPlugin } from '../plugin.ts';

let env: SchedulingEnv;
beforeAll(async () => {
  env = await startSchedulingEnv({ withRedis: true });
});
afterAll(async () => env?.stop());

async function buildApp() {
  const app = Fastify();
  await app.register(schedulingPlugin, {
    spaces: env.spaces,
    ports: env.ports,
    crypto: testNoteCrypto(),
    gatewayToken: GW_TOKEN,
    serviceToken: SVC_TOKEN,
  });
  await app.ready();
  return app;
}

const adminHeaders = (accountId: string, role: string) => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind: 'platform_admin', subject_id: accountId, session_id: newId(), auth_time: 1 }),
  [ROLES_HEADER]: role,
});

describe('PUT /v1/ops/scheduling/fee-forms (010, D55)', () => {
  it('nega sem credencial (401) e para papel diferente de sre (403); sre grava com justificativa e auditoria', async () => {
    const app = await buildApp();
    try {
      const noAuth = await app.inject({
        method: 'PUT',
        url: '/v1/ops/scheduling/fee-forms',
        payload: { allowed_forms: ['record_only'], justification: 'Liberação de teste' },
      });
      expect(noAuth.statusCode).toBe(401);

      const nonSre = await app.inject({
        method: 'PUT',
        url: '/v1/ops/scheduling/fee-forms',
        headers: adminHeaders(newId(), 'growth'),
        payload: { allowed_forms: ['record_only'], justification: 'Tentativa sem papel' },
      });
      expect(nonSre.statusCode).toBe(403);

      const sreId = newId();
      const ok = await app.inject({
        method: 'PUT',
        url: '/v1/ops/scheduling/fee-forms',
        headers: adminHeaders(sreId, 'sre'),
        payload: { allowed_forms: ['record_only', 'retain_deposit'], justification: 'Homologação controlada da D55' },
      });
      expect(ok.statusCode, ok.body).toBe(200);
      expect(ok.json().allowed_forms).toEqual(['record_only', 'retain_deposit']);

      const audit = await readAuditOutbox(env.spaces.platform as never, 'scheduling');
      expect(audit.some((a) => a.action === 'ops.scheduling.fee_forms.update' && a.justification === 'Homologação controlada da D55')).toBe(true);

      // Restaura padrão record_only para não deixar estado sujo.
      const restore = await app.inject({
        method: 'PUT',
        url: '/v1/ops/scheduling/fee-forms',
        headers: adminHeaders(sreId, 'sre'),
        payload: { allowed_forms: ['record_only'], justification: 'Restaura padrão record_only após teste' },
      });
      expect(restore.statusCode).toBe(200);
      expect(restore.json().allowed_forms).toEqual(['record_only']);
    } finally {
      await app.close();
    }
  });
});
