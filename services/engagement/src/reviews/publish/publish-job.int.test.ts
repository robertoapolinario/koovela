import Fastify, { type FastifyInstance } from 'fastify';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { domainLockDb, runJobOnce, type DomainJob } from '@koovela/platform-runtime';
import { actorHeaders, appointment, completedEvent, GW_TOKEN, outboxOf, startEngagementEnv, type EngagementEnv } from '../../__tests__/engagement-env.ts';
import { applySchedulingEvent } from '../../events/scheduling.ts';
import { domainModule } from '../../index.ts';
import { engagementPlugin } from '../../plugin.ts';
import { sharedSpaces, type EngagementSpaces } from '../../tenant-db.ts';

/** A tarefa registrada no domínio, disparada como o `workers` dispara: contexto, trava e conexões da produção. */
const SENT_AT = new Date(Date.now() - 49 * 3_600_000);
let env: EngagementEnv;
let spaces: EngagementSpaces;
let app: FastifyInstance;
let lockDb: ReturnType<typeof domainLockDb>;

beforeAll(async () => {
  env = await startEngagementEnv();
  spaces = env.openSpaces();
  lockDb = domainLockDb('engagement', process.env.MYSQL_HOST as string, Number(process.env.MYSQL_PORT), null);
  app = Fastify();
  await app.register(engagementPlugin, {
    spaces,
    ports: { consumer: async () => ({ name: 'Ana Souza', pre_registered: false }), businesses: async () => [{ business_id: BUSINESS, health_restrictions: false }] },
    storefront: { visibleBusinesses: async () => [] },
    gatewayToken: GW_TOKEN,
    enabled: () => true,
    now: () => SENT_AT,
  });
});
afterAll(async () => {
  await app?.close();
  await lockDb?.destroy();
  await sharedSpaces().destroy();
  await env?.stop();
});

const BUSINESS = newId();

it('a avaliação enviada há mais de 48 h é publicada, com evento de correlação válida', async () => {
  const a = appointment(await env.provision(), { businessId: BUSINESS, startAt: SENT_AT });
  await applySchedulingEvent(spaces, completedEvent(a, SENT_AT));
  const sent = await app.inject({
    method: 'POST',
    url: `/v1/consumer/appointments/${a.appointmentId}/review`,
    headers: { ...actorHeaders('consumer', a.consumerId), 'idempotency-key': newId() },
    payload: { rating: 5, comment: 'Amei' },
  });
  expect(sent.statusCode).toBe(201);

  const job = domainModule.jobs?.find((j) => j.name === 'review-publish') as DomainJob;
  expect(await runJobOnce(spaces.global, lockDb, 'engagement', job)).toBe('ran');

  const published = (await outboxOf(spaces, a.tenantId)).filter((e) => e.env.event_type === 'engagement.review.published.v1');
  expect(published).toHaveLength(1);
  expect(published[0]?.env).toMatchObject({ correlation_id: expect.stringMatching(/^[0-9a-f-]{36}$/), data: { appointment_id: a.appointmentId, rating: 5 } });
});
