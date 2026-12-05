import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import { workforceRoutes } from '../http/routes.ts';
import type { WorkforceSpaces } from '../tenant-db.ts';
import type { WorkforcePorts } from '../ports.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';

const stubSpaces: WorkforceSpaces = {
  platform: {} as never,
  tenant: () =>
    ({
      selectFrom: () => ({
        selectAll: () => ({ orderBy: () => ({ where: () => ({ execute: async () => [] }), execute: async () => [] }) }),
        select: () => ({ where: () => ({ executeTakeFirst: async () => null }) }),
      }),
    }) as never,
  destroy: async () => {},
};

const stubPorts = {} as unknown as WorkforcePorts;

withFlag('workforce.enabled', [true, false], (on, flags) => {
  it(on ? 'workforce ativo responde nas rotas de cliente e vitrine' : 'workforce desligado responde 404 com segurança', async () => {
    const app = Fastify({ genReqId: () => newId() });
    await app.register(workforceRoutes, {
      spaces: stubSpaces,
      ports: stubPorts,
      store: { put: async () => {} },
      cdnBaseUrl: 'https://cdn.koovela.com',
      maxBytes: 5_000_000,
      gatewayToken: () => GW,
      serviceToken: () => 's'.repeat(40),
      releaseOn: () => Boolean(flags['workforce.enabled']),
    });

    const res = await app.inject({
      method: 'GET',
      url: '/v1/tenant/professionals',
      headers: {
        [GATEWAY_TOKEN_HEADER]: GW,
        [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: T }),
        [TENANT_HEADER]: T,
        [ROLES_HEADER]: 'owner',
      },
    });
    expect(res.statusCode).toBe(on ? 200 : 404);
    await app.close();
  });
});
