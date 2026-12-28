import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely } from 'kysely';
import type { EngagementPorts } from '../clients/ports.ts';
import type { EngagementTenantDb } from '../db.ts';
import type { TeamCaller } from '../http/caller.ts';
import type { Enabled } from '../release-flag.ts';
import type { EngagementSpaces } from '../tenant-db.ts';

/** Permissão da 003 que o Proprietário concede ao Gerente para ver valores (PEN-03). */
export const MANAGER_BILLING_GRANT = 'manager.billing.view';
/** Agendamento que nunca se firmou não faz da pessoa cliente do negócio. */
export const NEVER_CLIENT = ['PENDENTE_PAGAMENTO', 'EXPIRADO'];
export const TWELVE_MONTHS_MS = 365 * 24 * 60 * 60_000;

/** O que a ficha usa das anotações. Quem monta o domínio entrega: `care-notes` não é importado daqui (G-IV). */
export interface RecordsCare {
  /** O colaborador atende o cliente neste negócio e ainda está na equipe. */
  attends(tdb: Kysely<EngagementTenantDb>, who: { readonly tenantId: string; readonly professionalId: string; readonly businessId: string; readonly consumerId: string; readonly now: Date }): Promise<boolean>;
  withActiveAlert(tdb: Kysely<EngagementTenantDb>, businessId: string, consumerIds: readonly Buffer[]): Promise<ReadonlySet<string>>;
}

export interface RecordsDeps {
  readonly care: RecordsCare;
  readonly spaces: EngagementSpaces;
  readonly enabled: () => Promise<Enabled>;
  readonly ports: () => EngagementPorts;
  readonly now?: (() => Date) | undefined;
}

/** Até onde a pessoa vê fichas e base (REQ-ANO-042/045). */
export interface RecordsReach {
  readonly tdb: Kysely<EngagementTenantDb>;
  readonly businessId: string;
  readonly health: boolean;
  /** `null`: a rede. */
  readonly branchIds: readonly string[] | null;
  /** Só o papel Colaborador: vê a ficha de quem atende, e não a base. */
  readonly onlyOwnClients: boolean;
  readonly seesSpend: boolean;
  /** Celular e e-mail completos; Colaborador e Suporte veem o celular mascarado. */
  readonly seesContact: boolean;
}

const isSupport = (caller: TeamCaller): boolean => caller.actorKind === 'support';

/** Resolve o negócio pedido e o alcance de quem pede. Flag desligada ou negócio de outro tenant: 404. */
export async function recordsReach(deps: RecordsDeps, caller: TeamCaller, businessId: string | undefined): Promise<RecordsReach> {
  if (!(await deps.enabled())(caller.tenantId)) throw new AppError('platform.not_found', 404);
  const businesses = await deps.ports().businesses(caller.tenantId);
  const business = businessId ? businesses.find((b) => b.business_id === businessId) : businesses[0];
  if (!business) throw new AppError('platform.not_found', 404);

  const has = (role: string): boolean => caller.roles.includes(role);
  const network = isSupport(caller) || has('owner');
  const branch = has('manager') || has('receptionist');
  if (!network && !branch && !has('professional')) throw new AppError('authz.forbidden', 403);
  return {
    tdb: deps.spaces.tenant(caller.tenantId),
    businessId: business.business_id,
    health: business.health_restrictions,
    branchIds: network ? null : branch ? caller.branchScope : [],
    onlyOwnClients: !network && !branch,
    seesSpend: !isSupport(caller) && (has('owner') || (has('manager') && Boolean(caller.grants?.includes(MANAGER_BILLING_GRANT)))),
    seesContact: !isSupport(caller) && (has('owner') || branch),
  };
}

/** O consumidor é cliente do negócio dentro do alcance? Senão, 404: nem a existência dele aparece. */
export async function assertReachesConsumer(care: RecordsCare, reach: RecordsReach, caller: TeamCaller, consumerId: string, now: Date): Promise<void> {
  const { tdb, businessId, branchIds } = reach;
  if (branchIds === null || branchIds.length > 0) {
    const row = await tdb
      .selectFrom('engagement_appointment_ref')
      .select('appointment_id')
      .where('business_id', '=', uuidToBin(businessId))
      .where('consumer_id', '=', uuidToBin(consumerId))
      .where('state', 'not in', NEVER_CLIENT)
      .$if(branchIds !== null, (q) => q.where('branch_id', 'in', (branchIds ?? []).map(uuidToBin)))
      .limit(1)
      .executeTakeFirst();
    if (row) return;
  }
  if (caller.roles.includes('professional') && caller.professionalId) {
    if (await care.attends(tdb, { tenantId: caller.tenantId, professionalId: caller.professionalId, businessId, consumerId, now })) return;
  }
  throw new AppError('platform.not_found', 404);
}
