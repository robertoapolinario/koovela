import { AppError } from '@koovela/platform-errors';
import { binToUuid } from '@koovela/platform-tenancy';
import { freezeAppointmentVersions } from '../appointments/freeze.ts';
import type { Kysely } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { publishPriceChangeNotice } from './events.ts';
import type { RuleVersionRow } from './rule.ts';

/**
 * Aviso de mudança de preço ou política antes da próxima vez (spec 013, T040; REQ-SER-013, SC-006; DF D59):
 * 1. o aviso sai assim que a mudança passa a valer, e a primeira vez com os termos novos só é criada 48 h depois;
 * 2. enquanto o prazo corre, essa vez fica de fora (não é criada nem com o preço antigo nem com o novo);
 * 3. até a primeira vez com os termos novos, o consumidor pode encerrar a série sem custo.
 */
export const PRICE_NOTICE_HOURS = 48;

type SeriesRow = SchedulingTenantDb['scheduling_series'];

/** O que o aviso usa do materializador (sem importar o materializador, que chama este módulo). */
interface NoticeDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly ports: SchedulingPorts;
}

export interface Terms {
  readonly priceCents: bigint;
  readonly policyVersionId: string | null;
}

export const termsKey = (t: Terms): string => `${t.priceCents.toString()}:${t.policyVersionId ?? '-'}`;

export const newTermsFrom = (noticeAt: Date): Date => new Date(noticeAt.getTime() + PRICE_NOTICE_HOURS * 3_600_000);

/** Termos da última vez criada da série (o preço e a política que o consumidor já conhece). */
async function lastTerms(deps: NoticeDeps, series: SeriesRow): Promise<{ terms: Terms; professionalId: string } | null> {
  const row = await deps.tenant
    .selectFrom('scheduling_series_occurrence as o')
    .innerJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['a.price_snapshot_cents', 'a.frozen', 'a.professional_id'])
    .where('o.series_id', '=', series.series_id)
    .where('o.state', '=', 'materialized')
    .orderBy('o.sequence', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (!row) return null;
  const frozen = (typeof row.frozen === 'string' ? JSON.parse(row.frozen) : row.frozen) as { policy_version_id?: string | null } | null;
  return {
    terms: { priceCents: BigInt(row.price_snapshot_cents), policyVersionId: frozen?.policy_version_id ?? null },
    professionalId: binToUuid(row.professional_id),
  };
}

export interface NoticeGate {
  /** A vez pode ser criada agora. */
  readonly allowed: boolean;
  /** A vez traz os termos avisados: ao ser criada, fecha o prazo do "encerrar sem custo". */
  readonly appliesNotice: boolean;
}

const ALLOW: NoticeGate = { allowed: true, appliesNotice: false };

/**
 * Antes de criar uma vez, compara o preço e a política vigentes na data dela com os da última vez criada.
 * Mudou e ainda não avisou: grava e publica o aviso, e a vez fica de fora. Avisou há menos de 48 h: fica de fora.
 */
export async function priceNoticeGate(
  deps: NoticeDeps,
  input: {
    readonly tenantId: string;
    readonly series: SeriesRow;
    readonly version: RuleVersionRow;
    readonly start: Date;
    readonly now: Date;
    readonly correlationId: string;
  },
): Promise<NoticeGate> {
  const last = await lastTerms(deps, input.series);
  if (!last) return ALLOW;

  let current: Terms;
  try {
    const frozen = await freezeAppointmentVersions(deps.ports, {
      tenantId: input.tenantId,
      businessId: binToUuid(input.series.business_id),
      branchId: binToUuid(input.series.branch_id),
      itemKind: input.version.item_kind,
      itemId: binToUuid(input.version.item_id),
      professionalId: input.version.professional_id ? binToUuid(input.version.professional_id) : last.professionalId,
      at: input.start,
      requirePublicVisibility: false,
    });
    current = { priceCents: frozen.priceSnapshotCents, policyVersionId: frozen.frozen.policy_version_id };
  } catch (err) {
    // Sem como ler os termos (ex.: serviço removido): a criação da vez segue e trata o erro como hoje.
    if (err instanceof AppError) return ALLOW;
    throw err;
  }

  const key = termsKey(current);
  if (key === termsKey(last.terms)) return ALLOW;

  const fresh = await deps.tenant
    .selectFrom('scheduling_series')
    .select(['price_notice_key', 'price_notice_at'])
    .where('series_id', '=', input.series.series_id)
    .executeTakeFirst();

  if (fresh?.price_notice_key !== key || !fresh.price_notice_at) {
    await deps.tenant.transaction().execute(async (trx) => {
      // O evento de preço e o materializador podem chegar juntos: só um grava e publica este aviso.
      const claimed = await trx
        .updateTable('scheduling_series')
        .set({ price_notice_key: key, price_notice_at: input.now, price_notice_applied_at: null, updated_at: input.now })
        .where('series_id', '=', input.series.series_id)
        .where((eb) => eb.or([eb('price_notice_key', 'is', null), eb('price_notice_key', '<>', key), eb('price_notice_at', 'is', null)]))
        .executeTakeFirst();
      if (Number(claimed.numUpdatedRows) === 0) return;
      await publishPriceChangeNotice(
        trx,
        {
          seriesId: binToUuid(input.series.series_id),
          consumerId: binToUuid(input.series.consumer_id),
          previousPriceCents: last.terms.priceCents,
          newPriceCents: current.priceCents,
          policyChanged: current.policyVersionId !== last.terms.policyVersionId,
          newTermsFrom: newTermsFrom(input.now),
        },
        { tenantId: input.tenantId, correlationId: input.correlationId, actor: { kind: 'system' } },
      );
    });
    return { allowed: false, appliesNotice: false };
  }

  if (input.now.getTime() < newTermsFrom(new Date(fresh.price_notice_at)).getTime()) return { allowed: false, appliesNotice: false };
  return { allowed: true, appliesNotice: true };
}

/** A primeira vez com os termos novos foi criada: termina o prazo do "encerrar sem custo". */
export async function markNoticeApplied(deps: NoticeDeps, series: SeriesRow, now: Date): Promise<void> {
  await deps.tenant
    .updateTable('scheduling_series')
    .set({ price_notice_applied_at: now })
    .where('series_id', '=', series.series_id)
    .where('price_notice_at', 'is not', null)
    .where('price_notice_applied_at', 'is', null)
    .execute();
}

/** O consumidor ainda pode encerrar sem custo: há aviso e a primeira vez com os termos novos não foi criada. */
export function canEndWithoutFees(series: Pick<SeriesRow, 'price_notice_at' | 'price_notice_applied_at'>): boolean {
  return Boolean(series.price_notice_at) && !series.price_notice_applied_at;
}
