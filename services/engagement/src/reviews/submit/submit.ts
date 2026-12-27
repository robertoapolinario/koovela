import type { Selectable, Transaction } from 'kysely';
import { AppError, PlatformErrors } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { ConsumerIdentity, EngagementPorts } from '../../clients/ports.ts';
import type { EngagementTenantDb } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { announceReview, type ReviewChange } from '../events.ts';
import { applyRating } from '../projections/ratings.ts';
import { authorDisplay, COMPLETED, PUBLISH_DELAY_MS, REVIEW_WINDOW_MS, serviceMonth, tagsFor, type ReviewTag } from '../rules.ts';
import { cancelRequest } from './requests.ts';

export interface SubmitDeps {
  readonly spaces: EngagementSpaces;
  readonly ports: () => EngagementPorts;
  readonly enabled: () => Promise<Enabled>;
  readonly now?: (() => Date) | undefined;
}

export interface ReviewInput {
  readonly rating: number;
  readonly tags: readonly ReviewTag[];
  readonly comment: string | null;
  readonly show_first_name: boolean;
}

export interface MyReview {
  readonly review_id: string;
  readonly rating: number;
  readonly tags: readonly string[];
  readonly comment: string | null;
  readonly show_first_name: boolean;
  readonly author_display: string;
  readonly state: string;
  readonly publish_at: string | null;
  readonly editable_until: string;
  readonly edited: boolean;
}

export type BlockedReason = 'review.not_completed' | 'review.window_closed' | 'review.otp_required' | 'review.already_reviewed';

/** O que a tela C16/W18 precisa para abrir: se dá para avaliar, até quando, e quem vai ver. */
export interface ReviewContext {
  readonly can_review: boolean;
  readonly can_edit: boolean;
  readonly blocked_reason: BlockedReason | null;
  readonly closes_at: string | null;
  readonly visibility: 'public' | 'private';
  readonly available_tags: readonly ReviewTag[];
  /** Como o nome aparece com "Mostrar meu primeiro nome" ligado. */
  readonly author_preview: string | null;
  readonly review: MyReview | null;
  /** Resposta do estabelecimento a esta avaliação, se houver. */
  readonly reply?: { readonly body: string };
}

type AppointmentRef = Selectable<EngagementTenantDb['engagement_appointment_ref']>;
type ReviewRow = Selectable<EngagementTenantDb['engagement_review']>;
type Trx = Transaction<EngagementTenantDb>;

const notFound = () => PlatformErrors.notFound();

/** Avaliação do próprio atendimento: enviar, ver, editar e remover (REQ-AVA-001 a 004). */
export class ReviewSubmission {
  private readonly deps: SubmitDeps;

  constructor(deps: SubmitDeps) {
    this.deps = deps;
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }

  /** O atendimento, só para o consumidor dele. O de outra pessoa responde como se não existisse. */
  private async own(consumerId: string, appointmentId: string): Promise<{ tenantId: string; ref: AppointmentRef; health: boolean }> {
    const { spaces } = this.deps;
    const row = await spaces.global.selectFrom('engagement_appointment_tenant').select('tenant_id').where('appointment_id', '=', uuidToBin(appointmentId)).executeTakeFirst();
    if (!row) throw notFound();
    const tenantId = binToUuid(row.tenant_id);
    if (!(await this.deps.enabled())(tenantId)) throw notFound();
    const ref = await spaces
      .tenant(tenantId)
      .selectFrom('engagement_appointment_ref')
      .selectAll()
      .where('appointment_id', '=', uuidToBin(appointmentId))
      .where('consumer_id', '=', uuidToBin(consumerId))
      .executeTakeFirst();
    if (!ref) throw notFound();
    const business = (await this.deps.ports().businesses(tenantId)).find((b) => b.business_id === binToUuid(ref.business_id));
    // Sem saber se o negócio é de saúde, vale a regra mais restrita: privada (REQ-AVA-011).
    return { tenantId, ref, health: business?.health_restrictions ?? true };
  }

  private find(tenantId: string, appointmentId: string): Promise<ReviewRow | undefined> {
    return this.deps.spaces.tenant(tenantId).selectFrom('engagement_review').selectAll().where('appointment_id', '=', uuidToBin(appointmentId)).executeTakeFirst();
  }

  private blockedBy(ref: AppointmentRef, consumer: ConsumerIdentity | null): BlockedReason | null {
    if (ref.state !== COMPLETED || !ref.completed_at) return 'review.not_completed';
    if (this.now().getTime() >= ref.completed_at.getTime() + REVIEW_WINDOW_MS) return 'review.window_closed';
    if (!consumer || consumer.pre_registered) return 'review.otp_required';
    return null;
  }

  async get(consumerId: string, appointmentId: string): Promise<ReviewContext> {
    const { tenantId, ref, health } = await this.own(consumerId, appointmentId);
    const [review, consumer] = await Promise.all([this.find(tenantId, appointmentId), this.deps.ports().consumer(consumerId)]);
    const visible = review?.state === 'removed' ? undefined : review;
    const reply = visible
      ? await this.deps.spaces.tenant(tenantId).selectFrom('engagement_review_reply').select('body').where('review_id', '=', visible.review_id).executeTakeFirst()
      : undefined;
    const blocked = review ? 'review.already_reviewed' : this.blockedBy(ref, consumer);
    return {
      can_review: blocked === null,
      can_edit: review !== undefined && review.state !== 'removed' && this.now() < review.editable_until,
      blocked_reason: blocked,
      closes_at: ref.completed_at ? new Date(ref.completed_at.getTime() + REVIEW_WINDOW_MS).toISOString() : null,
      visibility: health ? 'private' : 'public',
      available_tags: tagsFor(health),
      author_preview: consumer ? authorDisplay(consumer.name, true) : null,
      review: visible ? toView(visible) : null,
      ...(reply ? { reply: { body: reply.body } } : {}),
    };
  }

  async submit(consumerId: string, appointmentId: string, input: ReviewInput, idempotencyKey: string): Promise<MyReview> {
    const { tenantId, ref, health } = await this.own(consumerId, appointmentId);
    const replay = async (): Promise<MyReview | null> => {
      const existing = await this.find(tenantId, appointmentId);
      if (!existing) return null;
      if (existing.idempotency_key === idempotencyKey && existing.state !== 'removed') return toView(existing);
      throw new AppError('review.already_reviewed', 409);
    };
    const previous = await replay();
    if (previous) return previous;

    const consumer = await this.deps.ports().consumer(consumerId);
    const blocked = this.blockedBy(ref, consumer);
    if (blocked) throw new AppError(blocked, blocked === 'review.otp_required' ? 403 : 409);
    assertTags(input.tags, health);

    const now = this.now();
    const reviewId = uuidToBin(newId());
    try {
      return await this.deps.spaces.tenant(tenantId).transaction().execute(async (trx) => {
        await trx
          .insertInto('engagement_review')
          .values({
            review_id: reviewId,
            appointment_id: ref.appointment_id,
            consumer_id: ref.consumer_id,
            business_id: ref.business_id,
            branch_id: ref.branch_id,
            item_id: ref.item_id,
            professional_id: ref.professional_id,
            ...contentOf(input, consumer),
            service_month: serviceMonth(ref.start_at, ref.timezone),
            state: health ? 'private' : 'scheduled',
            publish_at: health ? null : new Date(now.getTime() + PUBLISH_DELAY_MS),
            editable_until: new Date((ref.completed_at as Date).getTime() + REVIEW_WINDOW_MS),
            idempotency_key: idempotencyKey,
          })
          .execute();
        await cancelRequest(trx, appointmentId);
        return toView(await announce(trx, tenantId, reviewId, 'submitted'));
      });
    } catch (err) {
      // Dois envios ao mesmo tempo: o banco só aceita um por atendimento.
      if ((err as { code?: string }).code !== 'ER_DUP_ENTRY') throw err;
      const winner = await replay();
      if (winner) return winner;
      throw err;
    }
  }

  async edit(consumerId: string, appointmentId: string, input: ReviewInput): Promise<MyReview> {
    const { tenantId, health } = await this.own(consumerId, appointmentId);
    assertTags(input.tags, health);
    const consumer = await this.deps.ports().consumer(consumerId);
    return this.change(tenantId, appointmentId, async (trx, review) => {
      if (this.now() >= review.editable_until) throw new AppError('review.window_closed', 409);
      await trx
        .updateTable('engagement_review')
        .set({ ...contentOf(input, consumer), edited_at: this.now() })
        .where('review_id', '=', review.review_id)
        .execute();
      if (review.state === 'published') await applyRating(trx, review, { sum: input.rating - review.rating, count: 0 }, this.now());
      return toView(await announce(trx, tenantId, review.review_id, 'edited'));
    });
  }

  /** Sai na hora, em qualquer prazo; o registro fica para auditoria e o atendimento não pode ser avaliado de novo. */
  async remove(consumerId: string, appointmentId: string): Promise<void> {
    const { tenantId } = await this.own(consumerId, appointmentId);
    await this.change(tenantId, appointmentId, async (trx, review) => {
      await trx.updateTable('engagement_review').set({ state: 'removed', removed_by: 'consumer', removed_at: this.now() }).where('review_id', '=', review.review_id).execute();
      if (review.state === 'published') await applyRating(trx, review, { sum: -review.rating, count: -1 }, this.now());
      await announce(trx, tenantId, review.review_id, 'removed');
    });
  }

  private change<T>(tenantId: string, appointmentId: string, fn: (trx: Trx, review: ReviewRow) => Promise<T>): Promise<T> {
    return this.deps.spaces.tenant(tenantId).transaction().execute(async (trx) => {
      const review = await trx.selectFrom('engagement_review').selectAll().where('appointment_id', '=', uuidToBin(appointmentId)).forUpdate().executeTakeFirst();
      if (!review || review.state === 'removed') throw notFound();
      return fn(trx, review);
    });
  }
}

function assertTags(tags: readonly ReviewTag[], health: boolean): void {
  const allowed = tagsFor(health);
  const refused = tags.findIndex((tag) => !allowed.includes(tag));
  if (refused >= 0) throw PlatformErrors.validation([{ pointer: `/body/tags/${refused}`, code: 'invalid_value' }]);
}

const contentOf = (input: ReviewInput, consumer: ConsumerIdentity | null) => ({
  rating: input.rating,
  tags: JSON.stringify([...new Set(input.tags)]),
  comment: input.comment,
  show_first_name: input.show_first_name,
  author_display: authorDisplay(consumer?.name ?? '', input.show_first_name),
});

/** Publica o evento a partir da linha gravada, na mesma transação. */
async function announce(trx: Trx, tenantId: string, reviewId: Buffer, change: ReviewChange): Promise<ReviewRow> {
  const r = await trx.selectFrom('engagement_review').selectAll().where('review_id', '=', reviewId).executeTakeFirstOrThrow();
  await announceReview(trx, tenantId, r, change);
  return r;
}

const toView = (r: ReviewRow): MyReview => ({
  review_id: binToUuid(r.review_id),
  rating: r.rating,
  tags: (typeof r.tags === 'string' ? JSON.parse(r.tags) : r.tags) as string[],
  comment: r.comment,
  show_first_name: Boolean(r.show_first_name),
  author_display: r.author_display,
  state: r.state,
  publish_at: r.publish_at?.toISOString() ?? null,
  editable_until: r.editable_until.toISOString(),
  edited: r.edited_at !== null,
});
