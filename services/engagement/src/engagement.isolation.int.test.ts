import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, startEngagementEnv, type EngagementEnv } from './__tests__/engagement-env.ts';
import { applySchedulingEvent } from './events/scheduling.ts';
import { registerEngagementIsolationCases } from './isolation.cases.ts';
import { engagementPlugin } from './plugin.ts';

// T035 — suíte de isolamento da spec 016 (`pnpm test:isolation`; CONST II).
let env: EngagementEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startEngagementEnv();
  const { a, b } = isolationTenants();
  for (const t of [a, b]) await env.provision(t.tenant_id);
  const consumers = new Map([a, b].map((t) => [t.tenant_id as string, newId()]));
  const consumerOf = (tenantId: string) => consumers.get(tenantId) as string;
  const spaces = env.openSpaces();
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces,
    gatewayToken: GW_TOKEN,
    enabled: () => true,
    ports: { consumer: async () => ({ name: 'Ana Souza', pre_registered: false }), businesses: async () => [] },
  });
  registerEngagementIsolationCases({
    app,
    gatewayToken: GW_TOKEN,
    consumerOf,
    seed: async (tenantId, reviewed) => {
      const ap = appointment(tenantId, { consumerId: consumerOf(tenantId) });
      await applySchedulingEvent(spaces, completedEvent(ap, new Date()));
      if (reviewed) {
        const res = await app.inject({ method: 'POST', url: `/v1/consumer/appointments/${ap.appointmentId}/review`, headers: { ...actorHeaders('consumer', ap.consumerId), 'idempotency-key': newId() }, payload: { rating: 5 } });
        expect(res.statusCode).toBe(201);
      }
      return ap.appointmentId;
    },
  });
});

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento multi-tenant da spec 016 (T035)', () => {
  it('a avaliação de B responde 404 para o consumidor de A; o controle B→B encontra', async () => {
    const cases = isolationCases().filter((c) => c.domain === 'engagement');
    expect(cases).toHaveLength(4);
    assertIsolation(await runIsolationMatrix(cases));
  });
});
