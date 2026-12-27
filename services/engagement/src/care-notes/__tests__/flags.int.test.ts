import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import { engagementPlugin } from '../../plugin.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

function fakeSpaces() {
  const reached: string[] = [];
  const query = {
    selectFrom: () => query,
    select: () => query,
    selectAll: () => query,
    where: () => query,
    orderBy: () => query,
    limit: () => query,
    execute: async () => [],
    executeTakeFirst: async () => undefined,
  };
  return {
    reached,
    spaces: {
      global: query,
      tenant: (id: string) => {
        reached.push(id);
        return query;
      },
      destroy: async () => undefined,
    } as never,
  };
}

// Flag de liberação da spec 020 no servidor (`engagement.care_notes`, safe_value: false).
withFlag('engagement.care_notes', [true, false], (on, flags) => {
  it(on ? 'ligada, a rota de configuração lê o tenant' : 'desligada, as rotas de consentimento e configuração respondem 404 sem tocar no tenant', async () => {
    const db = fakeSpaces();
    const tenantId = newId();
    const app = Fastify();
    await app.register(engagementPlugin, {
      spaces: db.spaces,
      gatewayToken: 'g'.repeat(40),
      careNotesEnabled: () => Boolean(flags['engagement.care_notes']),
      ports: {
        consumer: async () => null,
        businesses: async () => [{ business_id: newId(), name: 'Clínica Luz', health_restrictions: true }],
        businessDocument: async (t, b) => ({ business_id: b, name: 'Clínica Luz', person_type: 'company', document_formatted: 'CNPJ 11.222.333/0001-81', has_document: true }),
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/v1/tenant/care/settings',
      headers: {
        [GATEWAY_TOKEN_HEADER]: 'g'.repeat(40),
        [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), tenant_id: tenantId, auth_time: 0 }),
        [TENANT_HEADER]: tenantId,
        [ROLES_HEADER]: 'owner',
      },
    });
    expect(res.statusCode).toBe(on ? 200 : 404);
    expect(db.reached.length).toBeGreaterThanOrEqual(on ? 1 : 0);
    if (!on) expect(db.reached).toHaveLength(0);

    const linkRes = await app.inject({
      method: 'GET',
      url: '/v1/a/care-consent/invalidtoken123456',
      headers: { [GATEWAY_TOKEN_HEADER]: 'g'.repeat(40) },
    });
    expect(linkRes.statusCode).toBe(404);
    await app.close();
  });
});
