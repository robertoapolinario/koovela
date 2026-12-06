import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import type { SchedulingPorts } from '../clients/index.ts';
import { schedulingRoutes } from '../http/routes.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const B = '0190f0a1-0000-7000-8000-00000000000b';

const stubSpaces: SchedulingSpaces = {
  platform: {} as never,
  projections: {} as never,
  tenant: () =>
    ({
      selectFrom: () => ({
        selectAll: () => ({
          where: () => ({
            orderBy: () => ({ executeTakeFirst: async () => undefined }),
          }),
        }),
      }),
    }) as never,
  destroy: async () => {},
};

const stubPorts = {} as unknown as SchedulingPorts;

withFlag('scheduling.engine', [true, false], (on, flags) => {
  it(on ? 'scheduling ativo responde nas rotas de tenant' : 'scheduling desligado responde 404 com segurança', async () => {
    const app = Fastify({ genReqId: () => newId() });
    await app.register(schedulingRoutes, {
      spaces: stubSpaces,
      ports: stubPorts,
      getRedis: async () => null,
      gatewayToken: () => GW,
      serviceToken: () => 's'.repeat(40),
      releaseOn: () => Boolean(flags['scheduling.engine']),
    });

    const res = await app.inject({
      method: 'GET',
      url: `/v1/tenant/scheduling/settings?business_id=${B}`,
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
