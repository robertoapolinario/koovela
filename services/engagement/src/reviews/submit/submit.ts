import type { Selectable, Transaction } from 'kysely';
import { AppError, PlatformErrors } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { ConsumerIdentity, EngagementPorts } from '../../clients/ports.ts';
import type { EngagementTenantDb, HoldReason, ReviewState } from '../../db.ts';
import type { Enabled } from '../../release-flag.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { countSubmission, recordSpike } from '../antifraud/antifraud.ts';
import { decisionDue, openReport, syncQueue } from '../moderation/queue.ts';
import { screen } from '../screening/screening.ts';
import { currentTerms } from '../screening/terms.ts';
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

export type BlockedReason = 'review.not_completed' | 'review.window_closed' | 'review.otp_required' | 'review.already_reviewed' | 'review.staff_member';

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
  /** Só enquanto a avaliação está retida, ou depois de removida pela moderação: o que houve e por quê. */
  readonly moderation?: { readonly status: 'held'; readonly reason: HoldReason } | { readonly status: 'removed'; readonly note: string };
  /** Resposta do estabelecimento a esta avaliação, se houver. */
  readonly reply?: { readonly body: string };
}

type AppointmentRef = Selectable<EngagementTenantDb['engagement_appointment_ref']>;
type ReviewRow = Selectable<EngagementTenantDb['engagement_review']>;
type Trx = Transaction<EngagementTenantDb>;

/** Bloqueio de quem avalia, e não do atendimento. */
const FORBIDDEN: ReadonlySet<BlockedReason> = new Set(['review.otp_required', 'review.staff_member']);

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
    if (consumer.tenant_staff) return 'review.staff_member';
    return null;
  }

  async get(consumerId: string, appointmentId: string): Promise<ReviewContext> {
    const { tenantId, ref, health } = await this.own(consumerId, appointmentId);
    const [review, consumer] = await Promise.all([this.find(tenantId, appointmentId), this.deps.ports().consumer(consumerId, tenantId)]);
    const visible = review && !gone(review) ? review : undefined;
    const reply = visible
      ? await this.deps.spaces.tenant(tenantId).selectFrom('engagement_review_reply').select('body').where('review_id', '=', visible.review_id).executeTakeFirst()
      : undefined;
    const moderation = visible ? await this.moderationOf(tenantId, visible) : undefined;
    const blocked = review ? 'review.already_reviewed' : this.blockedBy(ref, consumer);
    return {
      can_review: blocked === null,
      can_edit: visible !== undefined && this.now() < visible.editable_until,
      blocked_reason: blocked,
      closes_at: ref.completed_at ? new Date(ref.completed_at.getTime() + REVIEW_WINDOW_MS).toISOString() : null,
      visibility: health ? 'private' : 'public',
      available_tags: tagsFor(health),
      author_preview: consumer ? authorDisplay(consumer.name, true) : null,
      review: visible ? toView(visible) : null,
      ...(moderation ? { moderation } : {}),
      ...(reply ? { reply: { body: reply.body } } : {}),
    };
  }

  private async moderationOf(tenantId: string, review: ReviewRow): Promise<ReviewContext['moderation']> {
    if (review.state === 'held' && review.hold_reason) return { status: 'held', reason: review.hold_reason };
    if (review.state !== 'removed') return undefined;
    const last = await this.deps.spaces
      .tenant(tenantId)
      .selectFrom('engagement_review_decision')
      .select('reason')
      .where('review_id', '=', review.review_id)
      .orderBy('created_at', 'desc')
      .limit(1)
      .executeTakeFirst();
    return { status: 'removed', note: last?.reason ?? '' };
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

    const consumer = await this.deps.ports().consumer(consumerId, tenantId);
    const blocked = this.blockedBy(ref, consumer);
    if (blocked) throw new AppError(blocked, FORBIDDEN.has(blocked) ? 403 : 409);
    assertTags(input.tags, health);

    const terms = await currentTerms(this.deps.spaces.global);
    const screened = screen(input.comment, terms, health);
    const now = this.now();
    const reviewId = uuidToBin(newId());
    try {
      const { view, holdReason } = await this.deps.spaces.tenant(tenantId).transaction().execute(async (trx) => {
        const spike = await countSubmission(trx, ref, now, terms.spike_min);
        const holdReason = screened ?? (spike ? 'volume_spike' : null);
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
            state: holdReason ? 'held' : clearedState(health),
            hold_reason: holdReason,
            announced: !holdReason,
            publish_at: health ? null : new Date(now.getTime() + PUBLISH_DELAY_MS),
            editable_until: new Date((ref.completed_at as Date).getTime() + REVIEW_WINDOW_MS),
            idempotency_key: idempotencyKey,
          })
          .execute();
        await cancelRequest(trx, appointmentId);
        return { view: toView(await announce(trx, tenantId, reviewId, holdReason ? 'held' : 'submitted')), holdReason };
      });
      if (holdReason) await syncQueue(this.deps.spaces, tenantId, reviewId, { kind: 'held', dueAt: decisionDue(now) });
      if (holdReason === 'volume_spike') recordSpike();
      return view;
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
    const terms = await currentTerms(this.deps.spaces.global);
    const now = this.now();
    const { view, reviewId, queue } = await this.change(tenantId, appointmentId, async (trx, review) => {
      if (now >= review.editable_until) throw new AppError('review.window_closed', 409);
      const rewritten = input.comment !== review.comment;
      const wasHeld = review.state === 'held';
      const wasRemoved = review.state === 'removed';
      // A removida pela moderação só volta com outro texto (D66).
      if (wasRemoved && !rewritten) throw new AppError('review.removed_by_moderation', 409);

      // O texto que a moderação já julgou, ou que já passou, não é triado de novo; o pico não depende do texto.
      const found = rewritten ? screen(input.comment, terms, health) : review.hold_reason;
      const holdReason = found ?? (review.hold_reason === 'volume_spike' ? review.hold_reason : null);
      const cleared = wasHeld || wasRemoved ? clearedState(health) : review.state;
      await trx
        .updateTable('engagement_review')
        .set({
          ...contentOf(input, consumer),
          edited_at: now,
          state: holdReason ? 'held' : cleared,
          hold_reason: holdReason,
          announced: Boolean(review.announced) || !holdReason,
          // Reenviada depois da remoção: as 48 h contam de novo.
          ...(wasRemoved ? { removed_at: null, removed_by: null, publish_at: review.publish_at && new Date(now.getTime() + PUBLISH_DELAY_MS) } : {}),
        })
        .where('review_id', '=', review.review_id)
        .execute();
      if (review.state === 'published') {
        await applyRating(trx, review, holdReason ? { sum: -review.rating, count: -1 } : { sum: input.rating - review.rating, count: 0 }, now);
      }
      const change = holdReason ? 'held' : review.announced ? 'edited' : 'submitted';
      const row = holdReason && wasHeld ? await reload(trx, review.review_id) : await announce(trx, tenantId, review.review_id, change);
      // Denúncia aberta continua à espera de decisão mesmo com o texto corrigido.
      const reported = await openReport(trx, review.review_id);
      const entry = holdReason ? { kind: 'held' as const, dueAt: decisionDue(now) } : reported ? { kind: 'reported' as const, dueAt: reported.due_at } : null;
      return { view: toView(row), reviewId: review.review_id, queue: Boolean(holdReason) === wasHeld ? undefined : entry };
    });
    // Sem mudança na retenção, a fila já está certa.
    if (queue !== undefined) await syncQueue(this.deps.spaces, tenantId, reviewId, queue);
    return view;
  }

  /** Sai na hora, em qualquer prazo; o registro fica para auditoria e o atendimento não pode ser avaliado de novo. */
  async remove(consumerId: string, appointmentId: string): Promise<void> {
    const { tenantId } = await this.own(consumerId, appointmentId);
    const reviewId = await this.change(tenantId, appointmentId, async (trx, review) => {
      await trx.updateTable('engagement_review').set({ state: 'removed', removed_by: 'consumer', removed_at: this.now(), hold_reason: null }).where('review_id', '=', review.review_id).execute();
      if (review.state === 'published') await applyRating(trx, review, { sum: -review.rating, count: -1 }, this.now());
      await trx.updateTable('engagement_review_report').set({ state: 'closed', decided_at: this.now() }).where('review_id', '=', review.review_id).where('state', '=', 'open').execute();
      if (review.state !== 'removed') await announce(trx, tenantId, review.review_id, 'removed');
      return review.review_id;
    });
    await syncQueue(this.deps.spaces, tenantId, reviewId, null);
  }

  private change<T>(tenantId: string, appointmentId: string, fn: (trx: Trx, review: ReviewRow) => Promise<T>): Promise<T> {
    return this.deps.spaces.tenant(tenantId).transaction().execute(async (trx) => {
      const review = await trx.selectFrom('engagement_review').selectAll().where('appointment_id', '=', uuidToBin(appointmentId)).forUpdate().executeTakeFirst();
      if (!review || gone(review)) throw notFound();
      return fn(trx, review);
    });
  }
}

/** Removida pelo autor, de vez. A removida pela moderação ele ainda vê, com o motivo, e pode corrigir (D66). */
const gone = (r: ReviewRow): boolean => r.state === 'removed' && r.removed_by !== 'moderation';

/** Estado de quem passou pela triagem ou foi liberada: em saúde, sempre privada (REQ-AVA-011). */
const clearedState = (health: boolean): ReviewState => (health ? 'private' : 'scheduled');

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

const reload = (trx: Trx, reviewId: Buffer): Promise<ReviewRow> => trx.selectFrom('engagement_review').selectAll().where('review_id', '=', reviewId).executeTakeFirstOrThrow();

/** Publica o evento a partir da linha gravada, na mesma transação. */
async function announce(trx: Trx, tenantId: string, reviewId: Buffer, change: ReviewChange): Promise<ReviewRow> {
  const r = await reload(trx, reviewId);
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
