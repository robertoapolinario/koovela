import { AppError, PlatformErrors } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { addDaysIso, localDateIsoOf, localDayRangeUtc } from '@koovela/domain-time-grid';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { sql, type Kysely, type Selectable, type Transaction } from 'kysely';
import type { BranchSummaryView, BusinessSummaryView } from '../clients/tenancy.ts';
import type { SchedulingPorts } from '../clients/index.ts';
import type { SchedulingGlobalDb, SchedulingTenantDb, WaitlistEntryState } from '../db.ts';
import { enqueueSchedulingEvent, type SchedulingEventContext } from '../events.ts';
import { settleOffers } from '../offers/state.ts';

/** Entradas ativas por consumidor e negócio (REQ-FIL-003; CONST 5). */
export const WAITLIST_ENTRY_LIMIT = 3;
/** A entrada vale até o fim do período, no máximo 30 dias (REQ-FIL-002). */
export const WAITLIST_MAX_DAYS = 30;
export const OPEN_STATES = ['active', 'offered'] as const;

/** Faixa do dia no fuso da filial; início igual ao fim é um horário específico. */
export interface DayWindow {
  readonly from: string;
  readonly to: string;
}

export interface JoinWaitlistInput {
  readonly tenantId: string;
  readonly slug: string;
  readonly consumerId: string;
  readonly branchId: string;
  readonly itemKind: 'service' | 'combo';
  readonly itemId: string;
  /** Nulo é qualquer profissional. */
  readonly professionalId: string | null;
  readonly periodFrom: string;
  readonly periodTo: string;
  readonly dayWindow: DayWindow | null;
  readonly correlationId: string;
}

/** `WaitlistEntry` do contrato waitlist-idle.openapi.yaml. */
export interface WaitlistEntryView {
  readonly entry_id: string;
  readonly state: 'active' | 'offered';
  readonly business_name: string;
  readonly business_slug: string;
  readonly branch_id: string;
  readonly branch_name: string;
  readonly item_kind: 'service' | 'combo';
  readonly item_id: string;
  readonly item_name: string;
  readonly professional_id: string | null;
  readonly professional_name: string | null;
  readonly period_from: string;
  readonly period_to: string;
  readonly day_window: DayWindow | null;
  readonly position: number;
  readonly queued_at: string;
}

export interface WaitlistDeps {
  readonly tenant: Kysely<SchedulingTenantDb>;
  readonly platform: Kysely<SchedulingGlobalDb>;
  readonly ports: SchedulingPorts;
  readonly now?: (() => Date) | undefined;
}

type Db = Kysely<SchedulingTenantDb> | Transaction<SchedulingTenantDb>;
type WaitlistRow = Omit<Selectable<SchedulingTenantDb['scheduling_waitlist_entry']>, 'expires_at' | 'updated_at'>;

export const entryColumns = [
  'entry_id',
  'business_id',
  'branch_id',
  'consumer_id',
  'item_kind',
  'item_id',
  'professional_id',
  sql<string>`DATE_FORMAT(period_from, '%Y-%m-%d')`.as('period_from'),
  sql<string>`DATE_FORMAT(period_to, '%Y-%m-%d')`.as('period_to'),
  'day_window',
  'queued_at',
  'state',
] as const;

/** Entra na fila (T011; REQ-FIL-001 a 003): confere negócio, serviço, profissional, período e o limite de filas. */
export async function joinWaitlist(deps: WaitlistDeps, input: JoinWaitlistInput): Promise<WaitlistEntryView> {
  const now = deps.now?.() ?? new Date();
  if ((await deps.ports.tenancy.getTenantState({ tenantId: input.tenantId })) !== 'active') {
    throw new AppError('scheduling.tenant_inactive', 403);
  }
  const businesses = await deps.ports.tenancy.getBusinessesSummary({ tenantId: input.tenantId });
  const business = businesses.find((b) => b.branches.some((br) => br.branch_id === input.branchId));
  const branch = business?.branches.find((b) => b.branch_id === input.branchId);
  // Tenant com dois negócios: a filial precisa ser do negócio do endereço público aberto.
  if (!business || !branch || (business.slug && business.slug !== input.slug)) throw new AppError('platform.not_found', 404);
  if (business.state === 'unpublished' || branch.state === 'paused' || branch.state === 'closed') {
    throw new AppError('scheduling.branch_not_bookable', 422);
  }
  const expiresAt = periodEnd(input, branch, now);

  const visible = await deps.ports.catalog.isItemPubliclyVisible({ tenantId: input.tenantId, slug: input.slug, itemKind: input.itemKind, itemId: input.itemId });
  if (!visible || !(await resolveItem(deps.ports, input, now))) throw new AppError('platform.not_found', 404);
  if (input.professionalId) {
    const eligible = await deps.ports.workforce.listEligibleProfessionals({ tenantId: input.tenantId, branchId: input.branchId, itemKind: input.itemKind, itemId: input.itemId });
    if (!eligible.some((p) => p.professional_id === input.professionalId)) throw new AppError('platform.not_found', 404);
  }

  const entryId = newId();
  const consumer = uuidToBin(input.consumerId);
  const businessId = uuidToBin(business.business_id);
  await deps.tenant.transaction().execute(async (trx) => {
    // A linha do contador do consumidor serve de trava: duas entradas ao mesmo tempo não passam do limite. O upsert já
    // pega a trava exclusiva; INSERT IGNORE seguido de FOR UPDATE daria deadlock entre pedidos simultâneos.
    await trx
      .insertInto('scheduling_consumer_future_counter')
      .values({ business_id: businessId, consumer_id: consumer, future_count: 0 })
      .onDuplicateKeyUpdate({ consumer_id: consumer })
      .execute();
    const open = await trx
      .selectFrom('scheduling_waitlist_entry')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('consumer_id', '=', consumer)
      .where('business_id', '=', businessId)
      .where('state', 'in', OPEN_STATES)
      .where('expires_at', '>', now)
      .executeTakeFirstOrThrow();
    if (Number(open.n) >= WAITLIST_ENTRY_LIMIT) throw new AppError('waitlist.limit_reached', 409);

    await trx
      .insertInto('scheduling_waitlist_entry')
      .values({
        entry_id: uuidToBin(entryId),
        business_id: businessId,
        branch_id: uuidToBin(input.branchId),
        consumer_id: consumer,
        item_kind: input.itemKind,
        item_id: uuidToBin(input.itemId),
        professional_id: input.professionalId ? uuidToBin(input.professionalId) : null,
        period_from: input.periodFrom,
        period_to: input.periodTo,
        day_window: input.dayWindow ? JSON.stringify(input.dayWindow) : null,
        queued_at: now,
        expires_at: expiresAt,
        state: 'active',
        updated_at: now,
      })
      .execute();
    await enqueueSchedulingEvent(
      trx,
      'scheduling.waitlist_entry.joined.v1',
      { entry_id: entryId, consumer_id: input.consumerId, branch_id: input.branchId, state: 'active' },
      { tenantId: input.tenantId, actorType: 'user', actorId: input.consumerId, correlationId: input.correlationId },
    );
    // Antes do commit: se o índice falhar, a entrada também não fica. Um índice sem entrada só é ignorado na lista.
    await deps.platform
      .insertInto('scheduling_waitlist_consumer_index')
      .values({ consumer_id: consumer, entry_id: uuidToBin(entryId), tenant_id: uuidToBin(input.tenantId) })
      .execute();
  });
  const row = await deps.tenant.selectFrom('scheduling_waitlist_entry').select(entryColumns).where('entry_id', '=', uuidToBin(entryId)).executeTakeFirstOrThrow();
  return viewOf(deps, input.tenantId, row, businesses, now);
}

/** Confere o período no fuso da filial e devolve quando a entrada vence. */
function periodEnd(input: JoinWaitlistInput, branch: BranchSummaryView, now: Date): Date {
  const today = localDateIsoOf(now, branch.timezone);
  const last = addDaysIso(today, WAITLIST_MAX_DAYS);
  const errors = [
    ...(input.periodFrom < today ? [{ pointer: '/body/period_from', code: 'in_past' }] : []),
    ...(input.periodTo < input.periodFrom ? [{ pointer: '/body/period_to', code: 'before_start' }] : []),
    ...(input.periodTo > last ? [{ pointer: '/body/period_to', code: 'too_far' }] : []),
    ...(input.dayWindow && input.dayWindow.to < input.dayWindow.from ? [{ pointer: '/body/day_window/to', code: 'before_start' }] : []),
  ];
  if (errors.length > 0) throw PlatformErrors.validation(errors);
  return localDayRangeUtc(input.periodTo, branch.timezone).end;
}

/** Nome e versão vigente do serviço ou combo na filial; nulo se não existir mais. */
export async function resolveItem(
  ports: SchedulingPorts,
  item: { readonly tenantId: string; readonly branchId: string; readonly itemKind: 'service' | 'combo'; readonly itemId: string },
  at: Date,
): Promise<{ readonly name?: string | undefined } | null> {
  const where = { tenantId: item.tenantId, branchId: item.branchId, at };
  return item.itemKind === 'service'
    ? ports.catalog.getServiceVersionAt({ ...where, serviceId: item.itemId })
    : ports.catalog.getComboPlan({ ...where, comboId: item.itemId });
}

/** Lugar entre quem espera o mesmo serviço na filial, em período que se cruza e com profissional compatível. */
async function positionOf(db: Db, row: WaitlistRow, now: Date): Promise<number> {
  const ahead = await db
    .selectFrom('scheduling_waitlist_entry')
    .select((eb) => eb.fn.countAll().as('n'))
    .where('branch_id', '=', row.branch_id)
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '>', now)
    .where('period_from', '<=', row.period_to)
    .where('period_to', '>=', row.period_from)
    .where('item_kind', '=', row.item_kind)
    .where('item_id', '=', row.item_id)
    .where((eb) => (row.professional_id ? eb.or([eb('professional_id', 'is', null), eb('professional_id', '=', row.professional_id)]) : eb.lit(true)))
    .where((eb) => eb.or([eb('queued_at', '<', row.queued_at), eb.and([eb('queued_at', '=', row.queued_at), eb('entry_id', '<', row.entry_id)])]))
    .executeTakeFirstOrThrow();
  return Number(ahead.n) + 1;
}

/** O driver devolve JSON como texto ou como objeto, conforme a coluna passa ou não por cast. */
export const dayWindowOf = (raw: unknown): DayWindow | null => (typeof raw === 'string' ? (JSON.parse(raw) as DayWindow) : ((raw as DayWindow | null) ?? null));

async function viewOf(
  deps: WaitlistDeps,
  tenantId: string,
  row: WaitlistRow,
  businesses: readonly BusinessSummaryView[],
  now: Date,
): Promise<WaitlistEntryView> {
  const branchId = binToUuid(row.branch_id);
  const itemId = binToUuid(row.item_id);
  const professionalId = row.professional_id ? binToUuid(row.professional_id) : null;
  const business = businesses.find((b) => b.business_id === binToUuid(row.business_id));
  // Um nome que não veio não pode esconder a entrada: sair da fila tem de continuar possível.
  const [item, professionals, position] = await Promise.all([
    resolveItem(deps.ports, { tenantId, branchId, itemKind: row.item_kind, itemId }, now).catch(() => null),
    professionalId
      ? deps.ports.workforce.listEligibleProfessionals({ tenantId, branchId, itemKind: row.item_kind, itemId }).catch(() => [])
      : Promise.resolve([]),
    positionOf(deps.tenant, row, now),
  ]);
  return {
    entry_id: binToUuid(row.entry_id),
    state: row.state as 'active' | 'offered',
    business_name: business?.name ?? 'Estabelecimento',
    business_slug: business?.slug ?? '',
    branch_id: branchId,
    branch_name: business?.branches.find((b) => b.branch_id === branchId)?.name ?? 'Unidade',
    item_kind: row.item_kind,
    item_id: itemId,
    item_name: item?.name ?? 'Serviço',
    professional_id: professionalId,
    professional_name: professionalId ? (professionals.find((p) => p.professional_id === professionalId)?.display_name ?? 'Profissional') : null,
    period_from: row.period_from,
    period_to: row.period_to,
    day_window: dayWindowOf(row.day_window),
    position,
    queued_at: new Date(row.queued_at).toISOString(),
  };
}

/** Entradas abertas do consumidor em um tenant, da mais antiga para a mais nova. */
export async function listTenantWaitlist(deps: WaitlistDeps, tenantId: string, consumerId: string): Promise<WaitlistEntryView[]> {
  const now = deps.now?.() ?? new Date();
  const rows = await deps.tenant
    .selectFrom('scheduling_waitlist_entry')
    .select(entryColumns)
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '>', now)
    .orderBy('queued_at')
    .execute();
  if (rows.length === 0) return [];
  const businesses = await deps.ports.tenancy.getBusinessesSummary({ tenantId }).catch(() => []);
  return Promise.all(rows.map((r) => viewOf(deps, tenantId, r, businesses, now)));
}

export async function waitlistTenantsOf(platform: Kysely<SchedulingGlobalDb>, consumerId: string): Promise<string[]> {
  const rows = await platform.selectFrom('scheduling_waitlist_consumer_index').select('tenant_id').distinct().where('consumer_id', '=', uuidToBin(consumerId)).execute();
  return rows.map((r) => binToUuid(r.tenant_id));
}

/** Tenant de uma entrada do próprio consumidor; nulo se for desconhecida ou de outra pessoa. */
export async function waitlistEntryTenant(platform: Kysely<SchedulingGlobalDb>, consumerId: string, entryId: string): Promise<string | null> {
  const row = await platform
    .selectFrom('scheduling_waitlist_consumer_index')
    .select('tenant_id')
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('entry_id', '=', uuidToBin(entryId))
    .executeTakeFirst();
  return row ? binToUuid(row.tenant_id) : null;
}

type ClosedState = Extract<WaitlistEntryState, 'fulfilled' | 'cancelled' | 'expired' | 'closed_auto'>;

/** Encerra entradas ainda abertas e publica o evento de cada uma. Devolve quantas encerrou. */
export async function closeEntries(
  trx: Transaction<SchedulingTenantDb>,
  entryIds: readonly Buffer[],
  state: ClosedState,
  now: Date,
  ctx: SchedulingEventContext,
): Promise<number> {
  if (entryIds.length === 0) return 0;
  const rows = await trx
    .selectFrom('scheduling_waitlist_entry')
    .select(['entry_id', 'consumer_id', 'branch_id'])
    .where('entry_id', 'in', [...entryIds])
    .where('state', 'in', OPEN_STATES)
    .forUpdate()
    .execute();
  for (const row of rows) {
    await trx.updateTable('scheduling_waitlist_entry').set({ state, updated_at: now }).where('entry_id', '=', row.entry_id).execute();
    await enqueueSchedulingEvent(
      trx,
      `scheduling.waitlist_entry.${state}.v1`,
      { entry_id: binToUuid(row.entry_id), consumer_id: binToUuid(row.consumer_id), branch_id: binToUuid(row.branch_id), state },
      ctx,
    );
  }
  // Fora da fila, a oferta que ainda corria deixa de valer e a vaga segue para as próximas pessoas.
  if (rows.length > 0) {
    const offers = await trx.selectFrom('scheduling_slot_offer').selectAll().where('entry_id', 'in', rows.map((r) => r.entry_id)).where('state', '=', 'sent').execute();
    await settleOffers(trx, offers, 'declined', now, ctx);
  }
  return rows.length;
}

/** Sai da fila (REQ-FIL-002). Entrada já encerrada responde como desconhecida. */
export async function leaveWaitlist(
  deps: Pick<WaitlistDeps, 'tenant' | 'platform' | 'now'>,
  input: { readonly tenantId: string; readonly consumerId: string; readonly entryId: string; readonly correlationId: string },
): Promise<void> {
  const now = deps.now?.() ?? new Date();
  const entryId = uuidToBin(input.entryId);
  const closed = await deps.tenant.transaction().execute((trx) =>
    closeEntries(trx, [entryId], 'cancelled', now, { tenantId: input.tenantId, actorType: 'user', actorId: input.consumerId, correlationId: input.correlationId }),
  );
  await removeFromIndex(deps.platform, [entryId]);
  if (closed === 0) throw new AppError('platform.not_found', 404);
}

/** Tira do índice global as entradas encerradas; repetir não faz mal. */
export async function removeFromIndex(platform: Kysely<SchedulingGlobalDb>, entryIds: readonly Buffer[]): Promise<void> {
  if (entryIds.length === 0) return;
  await platform.deleteFrom('scheduling_waitlist_consumer_index').where('entry_id', 'in', [...entryIds]).execute();
}

/** Encerra as entradas cujo período acabou (REQ-FIL-002). */
export async function expireWaitlistEntries(deps: Pick<WaitlistDeps, 'tenant' | 'platform' | 'now'>, tenantId: string, limit = 200): Promise<number> {
  const now = deps.now?.() ?? new Date();
  const due = await deps.tenant
    .selectFrom('scheduling_waitlist_entry')
    .select('entry_id')
    .where('state', 'in', OPEN_STATES)
    .where('expires_at', '<=', now)
    .limit(limit)
    .execute();
  const ids = due.map((r) => r.entry_id);
  if (ids.length === 0) return 0;
  const closed = await deps.tenant
    .transaction()
    .execute((trx) => closeEntries(trx, ids, 'expired', now, { tenantId, actorType: 'system', actorId: 'system:waitlist', correlationId: newId() }));
  await removeFromIndex(deps.platform, ids);
  return closed;
}
