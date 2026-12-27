import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, startEngagementEnv, type EngagementEnv } from './__tests__/engagement-env.ts';
import { applySchedulingEvent } from './events/scheduling.ts';
import { registerTeamIsolationCases } from './isolation.cases.ts';
import { engagementPlugin } from './plugin.ts';
import { publishDue } from './reviews/publish/publish.ts';

// T035: respostas e denúncias na suíte de isolamento da spec 016 (`pnpm test:isolation`; CONST II).
let env: EngagementEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startEngagementEnv();
  const { a, b } = isolationTenants();
  for (const t of [a, b]) await env.provision(t.tenant_id);
  const spaces = env.openSpaces();
  const businesses = new Set<string>();
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces,
    gatewayToken: GW_TOKEN,
    enabled: () => true,
    team: { ownProfessionalId: async () => null },
    ports: {
      consumer: async () => ({ name: 'Ana Souza', pre_registered: false }),
      businesses: async () => [...businesses].map((business_id) => ({ business_id, health_restrictions: false })),
    },
  });
  registerTeamIsolationCases({
    app,
    gatewayToken: GW_TOKEN,
    seed: async (tenantId) => {
      const ap = appointment(tenantId);
      businesses.add(ap.businessId);
      await applySchedulingEvent(spaces, completedEvent(ap, new Date()));
      const res = await app.inject({ method: 'POST', url: `/v1/consumer/appointments/${ap.appointmentId}/review`, headers: { ...actorHeaders('consumer', ap.consumerId), 'idempotency-key': newId() }, payload: { rating: 2 } });
      expect(res.statusCode, res.body).toBe(201);
      // Só a publicada pode ser denunciada.
      expect(await publishDue(spaces, tenantId, new Date(Date.now() + 49 * 3_600_000))).toBe(1);
      return res.json().review_id;
    },
  });
});

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

it('responder e denunciar a avaliação de B responde 404 para a equipe de A; o controle B→B encontra', async () => {
  const cases = isolationCases().filter((c) => c.domain === 'engagement');
  expect(cases).toHaveLength(2);
  assertIsolation(await runIsolationMatrix(cases));
});
