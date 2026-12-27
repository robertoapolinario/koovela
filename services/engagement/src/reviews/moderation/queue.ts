import type { Kysely, Selectable, Transaction } from 'kysely';
import { createLogger } from '@koovela/platform-logger';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementTenantDb, ModerationKind } from '../../db.ts';
import type { EngagementSpaces } from '../../tenant-db.ts';
import { perTenantJob } from '../tenant-job.ts';
import { recordOverdue } from './metrics.ts';

type Tenant = Kysely<EngagementTenantDb> | Transaction<EngagementTenantDb>;

const DECISION_BUSINESS_DAYS = 3;
const SATURDAY = 6;
const SUNDAY = 0;
/** Horário de Brasília, sem horário de verão desde 2019. */
const BRAZIL_OFFSET_MS = 3 * 3_600_000;

/**
 * Prazo da decisão: 3 dias úteis depois da entrada na fila (REQ-AVA-032). Só sábado e domingo não contam, como na
 * conciliação da 012: sem calendário de feriados na plataforma, o prazo sai mais curto, nunca mais longo.
 */
export function decisionDue(from: Date): Date {
  const local = new Date(from.getTime() - BRAZIL_OFFSET_MS);
  for (let left = DECISION_BUSINESS_DAYS; left > 0; ) {
    local.setUTCDate(local.getUTCDate() + 1);
    if (![SATURDAY, SUNDAY].includes(local.getUTCDay())) left -= 1;
  }
  return new Date(local.getTime() + BRAZIL_OFFSET_MS);
}

const log = createLogger({ service: 'engagement', level: 'info' });

/**
 * Espelha na fila global o que mudou no tenant. Chamar só depois de a transação terminar: a fila usa outra conexão, e
 * pedi-la com a transação aberta trava o grupo de conexões sob carga. Se falhar, a rodada periódica corrige.
 */
export async function syncQueue(spaces: EngagementSpaces, tenantId: string, reviewId: Buffer, entry: { readonly kind: ModerationKind; readonly dueAt: Date } | null): Promise<void> {
  try {
    await (entry ? enqueueModeration(spaces, tenantId, reviewId, entry.kind, entry.dueAt) : dequeueModeration(spaces, reviewId));
  } catch (err) {
    log.warn({ err, tenant_id: tenantId }, 'fila de moderação não atualizada; a rodada periódica corrige');
  }
}

async function enqueueModeration(spaces: EngagementSpaces, tenantId: string, reviewId: Buffer, kind: ModerationKind, dueAt: Date): Promise<void> {
  await spaces.global
    .insertInto('engagement_moderation_queue')
    .values({ review_id: reviewId, tenant_id: uuidToBin(tenantId), kind, due_at: dueAt })
    .onDuplicateKeyUpdate({ kind, due_at: dueAt })
    .execute();
}

async function dequeueModeration(spaces: EngagementSpaces, reviewId: Buffer): Promise<void> {
  await spaces.global.deleteFrom('engagement_moderation_queue').where('review_id', '=', reviewId).execute();
}

export type OpenReport = Selectable<EngagementTenantDb['engagement_review_report']>;
export const openReport = (db: Tenant, reviewId: Buffer): Promise<OpenReport | undefined> =>
  db.selectFrom('engagement_review_report').selectAll().where('review_id', '=', reviewId).where('state', '=', 'open').executeTakeFirst();

/** O que espera decisão no tenant, pela fonte: as retidas e as denúncias abertas. */
async function pending(db: Tenant): Promise<Map<string, { reviewId: Buffer; kind: ModerationKind; dueAt: Date }>> {
  const [held, reports] = await Promise.all([
    db.selectFrom('engagement_review').select(['review_id', 'created_at', 'edited_at']).where('state', '=', 'held').execute(),
    db.selectFrom('engagement_review_report').select(['review_id', 'due_at']).where('state', '=', 'open').execute(),
  ]);
  const out = new Map(reports.map((r) => [binToUuid(r.review_id), { reviewId: r.review_id, kind: 'reported' as ModerationKind, dueAt: r.due_at }]));
  for (const r of held) {
    const id = binToUuid(r.review_id);
    const own = decisionDue(r.edited_at ?? r.created_at);
    const reported = out.get(id)?.dueAt;
    out.set(id, { reviewId: r.review_id, kind: 'held', dueAt: reported && reported < own ? reported : own });
  }
  return out;
}

/** Deixa a fila igual ao que o tenant tem à espera de decisão. Devolve quantas linhas mudaram. */
export async function reconcileQueue(spaces: EngagementSpaces, tenantId: string): Promise<number> {
  const queued = await spaces.global.selectFrom('engagement_moderation_queue').selectAll().where('tenant_id', '=', uuidToBin(tenantId)).execute();
  const wanted = await pending(spaces.tenant(tenantId));
  let changed = 0;
  for (const q of queued) {
    const want = wanted.get(binToUuid(q.review_id));
    if (want?.kind === q.kind) wanted.delete(binToUuid(q.review_id));
    else if (!want) {
      await dequeueModeration(spaces, q.review_id);
      changed += 1;
    }
  }
  for (const w of wanted.values()) {
    await enqueueModeration(spaces, tenantId, w.reviewId, w.kind, w.dueAt);
    changed += 1;
  }
  return changed;
}

/** Corrige a fila e mede o que passou do prazo (SC-004), a cada 5 minutos. */
export function moderationQueueJob(deps: { readonly spaces: () => EngagementSpaces; readonly now?: (() => Date) | undefined }): DomainJob {
  const perTenant = perTenantJob('review-moderation-queue', 5 * 60_000, (tenantId) => reconcileQueue(deps.spaces(), tenantId));
  return {
    ...perTenant,
    run: async (db) => {
      const changed = await perTenant.run(db);
      const { count } = await deps
        .spaces()
        .global.selectFrom('engagement_moderation_queue')
        .select((eb) => eb.fn.countAll<string>().as('count'))
        .where('due_at', '<', deps.now?.() ?? new Date())
        .executeTakeFirstOrThrow();
      recordOverdue(Number(count));
      return changed;
    },
  };
}
