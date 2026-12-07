import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import type { SchedulingPorts } from '../clients/index.ts';
import { testNoteCrypto } from '../crypto.ts';
import { consumerAppointmentRoutes } from '../http/consumer.ts';
import { problemHandler } from '../http/problem.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'g'.repeat(40);
const C = '0190f0a1-0000-7000-8000-000000000010';
const T = '0190f0a1-0000-7000-8000-000000000011';

const stubSpaces: SchedulingSpaces = {
  platform: {} as never,
  projections: {
    selectFrom: () => ({
      selectAll: () => ({
        where: () => ({
          where: () => ({
            where: () => ({ orderBy: () => ({ limit: () => ({ offset: () => ({ execute: async () => [] }) }) }) }),
          }),
        }),
      }),
    }),
  } as never,
  tenant: () => ({}) as never,
  destroy: async () => {},
};

const stubPorts = {} as unknown as SchedulingPorts;

withFlag('scheduling.appointments', [true, false], (on, flags) => {
  it(
    on ? 'scheduling.appointments ativo lista Meus agendamentos (200)' : 'scheduling.appointments desligado retorna 404',
    async () => {
      const app = Fastify({ genReqId: () => newId() });
      problemHandler(app);
      consumerAppointmentRoutes(app, {
        spaces: stubSpaces,
        ports: stubPorts,
        getRedis: async () => null,
        getNoteCrypto: () => testNoteCrypto(),
        gatewayToken: () => GW,
        releaseAppointmentsOn: () => Boolean(flags['scheduling.appointments']),
      });

      const res = await app.inject({
        method: 'GET',
        url: '/v1/consumer/appointments?scope=upcoming',
        headers: {
          [GATEWAY_TOKEN_HEADER]: GW,
          [ACTOR_HEADER]: encodeActor({
            kind: 'consumer',
            subject_id: C,
            session_id: newId(),
            auth_time: 0,
          }),
          [TENANT_HEADER]: T,
          [ROLES_HEADER]: 'consumer',
        },
      });
      expect(res.statusCode).toBe(on ? 200 : 404);
      await app.close();
    },
  );
});
