import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertIsolation, isolationCases, isolationTenants, runIsolationMatrix } from '@koovela/testing-isolation';
import { GW_TOKEN, startNotificationEnv, type NotificationEnv } from './__tests__/notification-env.ts';
import { registerNotificationIsolationCases } from './isolation.cases.ts';
import { DbManageLinkStore } from './manage-link/db-manage-link.ts';
import { notificationPlugin } from './plugin.ts';

// T052 — suíte de isolamento da spec 011 (`pnpm test:isolation`; REQ-NOT-070, CONST II).
let env: NotificationEnv;
let app: FastifyInstance;

beforeAll(async () => {
  env = await startNotificationEnv();
  const { a, b } = isolationTenants();
  for (const t of [a, b]) await env.provision(t.tenant_id);
  const spaces = env.openSpaces();
  const links = new DbManageLinkStore(spaces);
  app = Fastify();
  await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN, unsubscribeSecret: 'u'.repeat(64), webhookSecret: 'w'.repeat(20) });
  registerNotificationIsolationCases({ app, links });
});

afterAll(async () => {
  await app?.close();
  await env?.stop();
});

describe('isolamento multi-tenant da spec 011 (T052)', () => {
  it('link de gestão de B responde 404 no espaço de A; o controle B→B encontra', async () => {
    const cases = isolationCases().filter((c) => c.domain === 'notification');
    expect(cases).toHaveLength(2);
    assertIsolation(await runIsolationMatrix(cases));
  });
});
