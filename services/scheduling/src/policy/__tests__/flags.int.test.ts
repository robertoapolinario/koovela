import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import { registerPolicyRoutes } from '../../http/policy.ts';
import { problemHandler } from '../../http/problem.ts';
import type { SchedulingSpaces } from '../../tenant-db.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-000000000011';
const B = '0190f0a1-0000-7000-8000-000000000012';

const stubSpaces: SchedulingSpaces = {
  platform: {} as never,
  projections: {} as never,
  tenant: () => {
    const chain = {
      selectAll: () => chain,
      select: () => chain,
      where: () => chain,
      orderBy: () => chain,
      limit: () => chain,
      execute: async () => [],
      executeTakeFirst: async () => undefined,
    };
    return { selectFrom: () => chain } as never;
  },
  destroy: async () => {},
};

withFlag('scheduling.policy_v1', [true, false], (on, flags) => {
  it(
    on
      ? 'scheduling.policy_v1 ativo permite consultar política do tenant (200)'
      : 'scheduling.policy_v1 desligado retorna 404',
    async () => {
      const app = Fastify({ genReqId: () => newId() });
      problemHandler(app);
      registerPolicyRoutes(app, {
        spaces: stubSpaces,
        gatewayToken: () => GW,
        assertFlag: () => {
          if (!flags['scheduling.policy_v1']) {
            throw Object.assign(new Error('Flag scheduling.policy_v1 desligada'), { statusCode: 404 });
          }
        },
      });

      const res = await app.inject({
        method: 'GET',
        url: `/v1/tenant/policy?business_id=${B}`,
        headers: {
          [GATEWAY_TOKEN_HEADER]: GW,
          [ACTOR_HEADER]: encodeActor({
            kind: 'staff',
            subject_id: newId(),
            session_id: newId(),
            auth_time: 0,
            tenant_id: T,
          }),
          [TENANT_HEADER]: T,
          [ROLES_HEADER]: 'owner',
        },
      });

      expect(res.statusCode).toBe(on ? 200 : 404);
      await app.close();
    },
  );
});
