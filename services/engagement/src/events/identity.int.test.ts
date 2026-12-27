import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startEngagementEnv, type EngagementEnv } from '../__tests__/engagement-env.ts';
import { domainModule } from '../index.ts';
import { ANONYMOUS_AUTHOR } from '../reviews/rules.ts';
import { applyConsumerDeactivated, identityTopology } from './identity.ts';

let env: EngagementEnv;

beforeAll(async () => {
  env = await startEngagementEnv();
}, 180_000);

afterAll(async () => {
  await env?.stop();
});

async function seedReview(tenantId: string, opts: { consumerId: string; authorDisplay: string; rating: number; comment: string; state?: 'published' | 'scheduled' }) {
  const reviewId = newId();
  const appointmentId = newId();
  await env
    .openSpaces()
    .tenant(tenantId)
    .insertInto('engagement_review')
    .values({
      review_id: uuidToBin(reviewId),
      appointment_id: uuidToBin(appointmentId),
      consumer_id: uuidToBin(opts.consumerId),
      business_id: uuidToBin(newId()),
      branch_id: uuidToBin(newId()),
      item_id: uuidToBin(newId()),
      professional_id: uuidToBin(newId()),
      rating: opts.rating,
      tags: JSON.stringify(['quality']),
      comment: opts.comment,
      show_first_name: true,
      author_display: opts.authorDisplay,
      service_month: '2026-12',
      state: opts.state ?? 'published',
      publish_at: new Date('2026-12-01T12:00:00Z'),
      editable_until: new Date('2026-12-02T12:00:00Z'),
      idempotency_key: `idem-${reviewId}`,
    })
    .execute();
  return reviewId;
}

describe('anonimização do autor ao excluir conta (016 / T040 parcial)', () => {
  it('registra o consumidor de identity.consumer.deactivated.v1 em domainModule.consumers', () => {
    const consumer = domainModule.consumers?.find((c) => c.topology.bindings.includes('identity.consumer.deactivated.v1'));
    expect(consumer, 'consumidor de identity.consumer.deactivated.v1 não registrado').toBeDefined();
    expect(consumer?.topology.exchange).toBe('identity.events');
    expect(consumer?.topology.queue).toBe(identityTopology.queue);
  });

  it('troca o nome do autor por "cliente Koovela", mantém nota e texto em todos os tenants e é idempotente', async () => {
    const spaces = env.openSpaces();
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const deletedConsumerId = newId();
    const otherConsumerId = newId();

    const revA = await seedReview(tenantA, {
      consumerId: deletedConsumerId,
      authorDisplay: 'Maria S.',
      rating: 5,
      comment: 'Atendimento excelente!',
    });
    const revB = await seedReview(tenantB, {
      consumerId: deletedConsumerId,
      authorDisplay: 'Maria S.',
      rating: 3,
      comment: 'Bom, mas atrasou um pouco.',
      state: 'scheduled',
    });
    const revOther = await seedReview(tenantA, {
      consumerId: otherConsumerId,
      authorDisplay: 'João P.',
      rating: 4,
      comment: 'Gostei bastante.',
    });

    const event = createEnvelope({
      event_type: 'identity.consumer.deactivated.v1',
      tenant_id: null,
      actor: { type: 'system', id: 'svc-identity' },
      correlation_id: newId(),
      data: { consumer_id: deletedConsumerId, erasure_request_id: newId() },
    });

    const first = await applyConsumerDeactivated(spaces, event);
    expect(first).toBeGreaterThanOrEqual(2);

    const rowA = await spaces.tenant(tenantA).selectFrom('engagement_review').selectAll().where('review_id', '=', uuidToBin(revA)).executeTakeFirstOrThrow();
    expect(rowA.author_display).toBe(ANONYMOUS_AUTHOR);
    expect(Number(rowA.show_first_name)).toBe(0);
    expect(rowA.rating).toBe(5);
    expect(rowA.comment).toBe('Atendimento excelente!');
    expect(rowA.state).toBe('published');

    const rowB = await spaces.tenant(tenantB).selectFrom('engagement_review').selectAll().where('review_id', '=', uuidToBin(revB)).executeTakeFirstOrThrow();
    expect(rowB.author_display).toBe(ANONYMOUS_AUTHOR);
    expect(Number(rowB.show_first_name)).toBe(0);
    expect(rowB.rating).toBe(3);
    expect(rowB.comment).toBe('Bom, mas atrasou um pouco.');
    expect(rowB.state).toBe('scheduled');

    // Outro consumidor permanece intacto.
    const rowOther = await spaces.tenant(tenantA).selectFrom('engagement_review').selectAll().where('review_id', '=', uuidToBin(revOther)).executeTakeFirstOrThrow();
    expect(rowOther.author_display).toBe('João P.');
    expect(Number(rowOther.show_first_name)).toBe(1);
    expect(rowOther.rating).toBe(4);

    // Reentrega do mesmo evento é idempotente.
    const replay = await applyConsumerDeactivated(spaces, event);
    expect(replay).toBe(0);
    const rowAAfter = await spaces.tenant(tenantA).selectFrom('engagement_review').selectAll().where('review_id', '=', uuidToBin(revA)).executeTakeFirstOrThrow();
    expect(rowAAfter.author_display).toBe(ANONYMOUS_AUTHOR);
    expect(rowAAfter.rating).toBe(5);
    expect(rowAAfter.comment).toBe('Atendimento excelente!');
  });
});
