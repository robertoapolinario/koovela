import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { DomainJob } from '@koovela/platform-runtime';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import { PAYMENTS_EXCHANGE } from '../appointments/on-payment-approved.ts';
import { packageSessionOf } from '../appointments/package-sessions.ts';
import type { FreeTimeCache } from '../cache/free-time-cache.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingTenantDb } from '../db.ts';
import { CATALOG_EXCHANGE, SCHEDULING_EXCHANGE, WORKFORCE_EXCHANGE } from '../domain.ts';
import { listAllTenantIdsFromSchemata, requestUuid } from '../events.ts';
import { sharedRedis } from '../redis.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';
import { countsAsFuture, FUTURE_OCCURRENCES, type MaterializerDeps } from './materializer.ts';
import { nextOccurrence, noticeSeriesTerms } from './price-notice-trigger.ts';
import { versionFor, type RuleVersionRow } from './rule.ts';
import { awaitPayment } from './state.ts';

/**
 * Eventos de outros domínios que mudam a série (spec 013, T044 e T046):
 * - 012: pacote esgotado e consentimento recorrente revogado levam a `awaiting_payment` (REQ-SER-003/044);
 * - 007: término do vínculo marca a série para a equipe passar a outro profissional (REQ-SER-042);
 * - 006 e 010: mudança de preço ou política em vigor dispara o aviso na hora (REQ-SER-013; DF D59).
 *
 * Todos são idempotentes pelo próprio estado da série (chave natural, CONST IX), sem inbox: reentregar o
 * evento não muda nada, e uma falha no meio é refeita por inteiro.
 */
type SeriesRow = SchedulingTenantDb['scheduling_series'];
type Spaces = () => SchedulingSpaces;
type Ports = () => SchedulingPorts;
type Cache = () => FreeTimeCache;
type Clock = () => Date;
const systemClock: Clock = () => new Date();

const missingTable = (e: { code?: string }): boolean => e.code === 'ER_NO_SUCH_TABLE' || e.code === 'ER_BAD_DB_ERROR';

const depsFor = (spaces: Spaces, ports: Ports, cache: Cache, tenantId: string, now: Clock): MaterializerDeps => ({
  tenant: spaces().tenant(tenantId),
  projections: spaces().projections,
  ports: ports(),
  getRedis: () => sharedRedis().catch(() => null),
  cache: cache(),
  now,
});

export const seriesPaymentsTopology: Topology = {
  exchange: PAYMENTS_EXCHANGE,
  queue: 'scheduling.series.payments',
  bindings: ['payments.balance.changed.v1', 'payments.card_consent.revoked.v1'],
  dlq: 'scheduling.series.payments.dlq',
};

export function seriesPaymentsConsumer(spaces: Spaces, ports: Ports, cache: Cache, now: Clock = systemClock) {
  return {
    topology: seriesPaymentsTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      if (!env.tenant_id) return 'ignored';
      const d = (env.data ?? {}) as Record<string, unknown>;
      const correlationId = env.correlation_id ?? env.event_id;
      const occurredAt = new Date(env.occurred_at);

      if (env.event_type === 'payments.balance.changed.v1') {
        if (typeof d.account_id !== 'string') return 'ignored';
        const available = typeof d.available === 'number' ? d.available : d.balance;
        if (typeof available !== 'number' || available > 0) return 'ignored';
        const deps = depsFor(spaces, ports, cache, env.tenant_id, now);
        const rows = await deps.tenant
          .selectFrom('scheduling_series')
          .selectAll()
          .where('payment_mode', '=', 'package')
          .where('package_account_id', '=', uuidToBin(d.account_id))
          .where('state', '=', 'active')
          .execute();
        return awaitAll(deps, rows, { tenantId: env.tenant_id, correlationId, occurredAt }, (s) => lacksSession(deps.tenant, s, now()));
      }

      if (env.event_type !== 'payments.card_consent.revoked.v1') return 'ignored';
      if (d.consent !== 'recurring' || typeof d.consumer_id !== 'string' || typeof d.card_id !== 'string') return 'ignored';
      // O cartão salvo é do consumidor, não do estabelecimento: vale para as séries dele em todos.
      const indexed = await spaces()
        .projections.selectFrom('scheduling_consumer_appointments_index')
        .select('tenant_id')
        .distinct()
        .where('consumer_id', '=', uuidToBin(d.consumer_id))
        .execute();
      const tenantIds = new Set([env.tenant_id, ...indexed.map((r) => binToUuid(r.tenant_id))]);
      let applied = false;
      for (const tenantId of tenantIds) {
        const deps = depsFor(spaces, ports, cache, tenantId, now);
        const rows = await deps.tenant
          .selectFrom('scheduling_series')
          .selectAll()
          .where('consumer_id', '=', uuidToBin(d.consumer_id))
          .where('payment_mode', '=', 'deposit_per_occurrence')
          .where('card_authorization_ref', '=', d.card_id)
          .where('state', '=', 'active')
          .execute();
        if ((await awaitAll(deps, rows, { tenantId, correlationId, occurredAt }, async () => true)) === 'applied') applied = true;
      }
      return applied ? 'applied' : 'ignored';
    },
  };
}

async function awaitAll(
  deps: MaterializerDeps,
  rows: readonly SeriesRow[],
  input: { readonly tenantId: string; readonly correlationId: string; readonly occurredAt: Date },
  needed: (series: SeriesRow) => Promise<boolean>,
): Promise<string> {
  let applied = false;
  for (const series of rows) {
    if (await paymentChosenAfter(deps.tenant, series, input.occurredAt)) continue;
    if (!(await needed(series))) continue;
    if (await awaitPayment(deps.tenant, series, { tenantId: input.tenantId, correlationId: input.correlationId, now: deps.now?.() ?? new Date() })) applied = true;
  }
  return applied ? 'applied' : 'ignored';
}

/** Evento atrasado: a forma de pagamento foi escolhida (na criação ou depois) quando ele já tinha acontecido. */
async function paymentChosenAfter(tenant: Kysely<SchedulingTenantDb>, series: SeriesRow, occurredAt: Date): Promise<boolean> {
  const chosen = await tenant
    .selectFrom('scheduling_series_change')
    .select('change_id')
    .where('series_id', '=', series.series_id)
    .where('kind', 'in', ['create', 'change_payment'])
    .where('at', '>', occurredAt)
    .limit(1)
    .executeTakeFirst();
  return Boolean(chosen);
}

/**
 * Sem sessão livre no pacote, falta pagamento quando alguma vez futura não tem sessão reservada ou quando a
 * série ainda precisa criar a próxima (US4, cenário 5). Com as 4 futuras já cobertas, a série segue ativa. A
 * vez 1 é o agendamento de origem, que tem o seu próprio pagamento.
 */
async function lacksSession(tenant: Kysely<SchedulingTenantDb>, series: SeriesRow, now: Date): Promise<boolean> {
  const rows = await tenant
    .selectFrom('scheduling_series_occurrence as o')
    .leftJoin('scheduling_appointment as a', 'a.appointment_id', 'o.appointment_id')
    .select(['o.sequence', 'o.state', 'a.state as appointment_state', 'a.frozen'])
    .where('o.series_id', '=', series.series_id)
    .where('o.planned_start', '>', now)
    .execute();
  const future = rows.filter((o) => countsAsFuture(o.state, o.appointment_state));
  const uncovered = future.some((o) => {
    if (o.sequence === 1) return false;
    const frozen = (typeof o.frozen === 'string' ? JSON.parse(o.frozen) : o.frozen) as Record<string, unknown> | null;
    return !packageSessionOf(frozen ?? {});
  });
  if (uncovered) return true;
  return future.length < FUTURE_OCCURRENCES && (await nextOccurrence(tenant, series.series_id, now)) !== null;
}

export const seriesWorkforceTopology: Topology = {
  exchange: WORKFORCE_EXCHANGE,
  queue: 'scheduling.series.workforce',
  bindings: ['workforce.engagement.ended.v1', 'workforce.engagement.ending_scheduled.v1'],
  dlq: 'scheduling.series.workforce.dlq',
};

export function seriesWorkforceConsumer(spaces: Spaces) {
  return {
    topology: seriesWorkforceTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      if (!env.tenant_id || typeof d.professional_id !== 'string' || typeof d.end_date !== 'string') return 'ignored';
      const tenant = spaces().tenant(env.tenant_id);
      const proBin = uuidToBin(d.professional_id);
      const versions = await openSeriesVersions(tenant, (q) => q.where('v.professional_id', '=', proBin));
      const ids = [...versions].filter(([, v]) => v.professional_id?.equals(proBin)).map(([, v]) => v.series_id);
      if (ids.length === 0) return 'ignored';
      await tenant.updateTable('scheduling_series').set({ professional_ends_on: d.end_date }).where('series_id', 'in', ids).where('state', '<>', 'ended').execute();
      return 'applied';
    },
  };
}

export const seriesCatalogTopology: Topology = {
  exchange: CATALOG_EXCHANGE,
  queue: 'scheduling.series.catalog',
  bindings: ['catalog.service.changed.v1', 'catalog.service.version_published.v1', 'catalog.combo.changed.v1', 'catalog.branch_availability.changed.v1'],
  dlq: 'scheduling.series.catalog.dlq',
};

/** Mudança de preço no catálogo: avisa as séries do serviço ou combo assim que ela passa a valer. */
export function seriesCatalogConsumer(spaces: Spaces, ports: Ports, cache: Cache, now: Clock = systemClock) {
  return {
    topology: seriesCatalogTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      const itemId = d.item_id ?? d.service_id;
      if (!env.tenant_id || typeof itemId !== 'string' || !inForce(d.valid_from, now())) return 'ignored';
      const itemKind = d.item_kind === 'combo' ? 'combo' : 'service';
      const branchId = typeof d.branch_id === 'string' ? d.branch_id : null;
      const deps = depsFor(spaces, ports, cache, env.tenant_id, now);
      const versions = await openSeriesVersions(deps.tenant, (q) => {
        const byItem = q.where('v.item_kind', '=', itemKind).where('v.item_id', '=', uuidToBin(itemId)).where('s.state', '=', 'active');
        return branchId ? byItem.where('s.branch_id', '=', uuidToBin(branchId)) : byItem;
      });
      return noticeAll(deps, [...versions.keys()], { tenantId: env.tenant_id, correlationId: env.correlation_id ?? env.event_id });
    },
  };
}

export const seriesPolicyTopology: Topology = {
  exchange: SCHEDULING_EXCHANGE,
  queue: 'scheduling.series.policy',
  bindings: ['scheduling.policy.changed.v1'],
  dlq: 'scheduling.series.policy.dlq',
};

/** Política nova já em vigor: avisa as séries do estabelecimento. A agendada fica com `seriesPolicyEffectiveJob`. */
export function seriesPolicyConsumer(spaces: Spaces, ports: Ports, cache: Cache, now: Clock = systemClock) {
  return {
    topology: seriesPolicyTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const d = (env.data ?? {}) as Record<string, unknown>;
      if (!env.tenant_id || typeof d.business_id !== 'string' || !inForce(d.valid_from, now())) return 'ignored';
      const deps = depsFor(spaces, ports, cache, env.tenant_id, now);
      return noticeAll(deps, await activeSeriesOf(deps.tenant, uuidToBin(d.business_id)), {
        tenantId: env.tenant_id,
        correlationId: env.correlation_id ?? env.event_id,
      });
    },
  };
}

const POLICY_EFFECTIVE = 'scheduling.series.policy_effective';

/**
 * Política agendada que chegou à vigência. A 010 publica `scheduling.policy.changed.v1` só na gravação, então
 * o `workers` procura as versões agendadas já vigentes; a inbox guarda as que já foram tratadas, depois de
 * todas as séries do estabelecimento.
 */
export async function noticeEffectivePolicies(deps: MaterializerDeps, input: { readonly tenantId: string }): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.tenant
    .selectFrom('scheduling_policy_version as v')
    .innerJoin('scheduling_policy as p', 'p.policy_id', 'v.policy_id')
    .select(['v.policy_version_id', 'p.business_id'])
    .where('v.status', '=', 'scheduled')
    .where('v.valid_from', '<=', now)
    .execute();
  let handled = 0;
  for (const v of due) {
    const versionId = binToUuid(v.policy_version_id);
    const seen = await deps.tenant.selectFrom('scheduling_inbox').select('event_id').where('consumer', '=', POLICY_EFFECTIVE).where('event_id', '=', versionId).executeTakeFirst();
    if (seen) continue;
    await noticeAll(deps, await activeSeriesOf(deps.tenant, v.business_id), { tenantId: input.tenantId, correlationId: requestUuid(`series-policy:${versionId}`) });
    await deps.tenant.insertInto('scheduling_inbox').values({ consumer: POLICY_EFFECTIVE, event_id: versionId }).ignore().execute();
    handled += 1;
  }
  return handled;
}

export function seriesPolicyEffectiveJob(spaces: Spaces, ports: Ports, cache: Cache): DomainJob {
  return {
    name: 'series-policy-effective',
    everyMs: 60_000,
    run: async (db) => {
      let total = 0;
      for (const tenantId of await listAllTenantIdsFromSchemata(db)) {
        total += await noticeEffectivePolicies(depsFor(spaces, ports, cache, tenantId, systemClock), { tenantId }).catch((e: { code?: string }) => {
          if (missingTable(e)) return 0;
          throw e;
        });
      }
      return total;
    },
  };
}

/** Versão agendada para depois ainda não vale: o catálogo publica de novo ao ativá-la. */
function inForce(validFrom: unknown, now: Date): boolean {
  return typeof validFrom !== 'string' || Date.parse(validFrom) <= now.getTime();
}

async function noticeAll(deps: MaterializerDeps, seriesIds: readonly string[], input: { readonly tenantId: string; readonly correlationId: string }): Promise<string> {
  let noticed = 0;
  for (const seriesId of seriesIds) if (await noticeSeriesTerms(deps, { ...input, seriesId })) noticed += 1;
  return noticed > 0 ? 'applied' : 'ignored';
}

async function activeSeriesOf(tenant: Kysely<SchedulingTenantDb>, businessBin: Buffer): Promise<string[]> {
  const rows = await tenant.selectFrom('scheduling_series').select('series_id').where('business_id', '=', businessBin).where('state', '=', 'active').execute();
  return rows.map((r) => binToUuid(r.series_id));
}

const openSeriesQuery = (tenant: Kysely<SchedulingTenantDb>) =>
  tenant.selectFrom('scheduling_series as s').innerJoin('scheduling_series_rule_version as v', 'v.series_id', 's.series_id').select('s.series_id').where('s.state', '<>', 'ended');

/** Versão vigente da regra das séries abertas que têm alguma versão no filtro. */
async function openSeriesVersions(
  tenant: Kysely<SchedulingTenantDb>,
  filter: (q: ReturnType<typeof openSeriesQuery>) => ReturnType<typeof openSeriesQuery>,
): Promise<Map<string, RuleVersionRow>> {
  const ids = (await filter(openSeriesQuery(tenant)).distinct().execute()).map((r) => r.series_id);
  const out = new Map<string, RuleVersionRow>();
  if (ids.length === 0) return out;
  const versions = (await tenant.selectFrom('scheduling_series_rule_version').selectAll().where('series_id', 'in', ids).execute()) as RuleVersionRow[];
  for (const id of ids) {
    const current = versionFor(versions.filter((v) => v.series_id.equals(id)), Number.MAX_SAFE_INTEGER);
    if (current) out.set(binToUuid(id), current);
  }
  return out;
}
