import { expand } from '@koovela/domain-recurrence';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { SchedulingTenantDb } from '../db.ts';
import type { MaterializerDeps } from './materializer.ts';
import { priceNoticeGate } from './price-change-notice.ts';
import { ruleOf, versionFor, type RuleVersionRow } from './rule.ts';

export interface NextOccurrence {
  readonly sequence: number;
  readonly start: Date;
  readonly version: RuleVersionRow;
}

/** Próxima vez que o materializador criaria (a primeira futura depois das já gravadas); null no fim da série. */
export async function nextOccurrence(tenant: Kysely<SchedulingTenantDb>, seriesBin: Buffer, now: Date): Promise<NextOccurrence | null> {
  const versions = (await tenant.selectFrom('scheduling_series_rule_version').selectAll().where('series_id', '=', seriesBin).execute()) as RuleVersionRow[];
  const last = await tenant
    .selectFrom('scheduling_series_occurrence')
    .select((eb) => eb.fn.max('sequence').as('n'))
    .where('series_id', '=', seriesBin)
    .executeTakeFirst();
  const from = Number(last?.n ?? 0) + 1;
  for (let sequence = from; sequence < from + 200; sequence += 1) {
    const version = versionFor(versions, sequence);
    if (!version) return null;
    const [occ] = expand(ruleOf(version), sequence, 1);
    if (!occ) return null;
    if (occ.startUtc.getTime() > now.getTime()) return { sequence, start: occ.startUtc, version };
  }
  return null;
}

/**
 * Aviso na hora em que o preço ou a política muda (spec 013, T046; REQ-SER-013, SC-006; DF D59), sem esperar
 * a série precisar de uma vez nova. Usa a comparação do materializador, então a mesma mudança avisa uma vez
 * só, e as 48 h contam deste aviso. Série sem próxima vez não tem o que avisar.
 */
export async function noticeSeriesTerms(
  deps: MaterializerDeps,
  input: { readonly tenantId: string; readonly seriesId: string; readonly correlationId: string },
): Promise<boolean> {
  const now = deps.now?.() ?? new Date();
  const seriesBin = uuidToBin(input.seriesId);
  const series = await deps.tenant.selectFrom('scheduling_series').selectAll().where('series_id', '=', seriesBin).executeTakeFirst();
  if (!series || series.state !== 'active') return false;
  const next = await nextOccurrence(deps.tenant, seriesBin, now);
  if (!next) return false;
  const gate = await priceNoticeGate(deps, { tenantId: input.tenantId, series, version: next.version, start: next.start, now, correlationId: input.correlationId });
  return !gate.allowed;
}
