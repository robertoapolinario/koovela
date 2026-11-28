import type { Kysely, Transaction } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId, type Envelope } from '@koovela/platform-outbox';
import { schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import type { ActorType, TenancyDb, TenantState } from '../db.ts';
import { DOMAIN } from '../domain.ts';

/**
 * Máquina de estados do tenant (spec 002, T021; REQ-TEN-011/012; data-model §3; research R9).
 * Toda transição grava `tenancy_tenant_state_transition` e o evento na outbox na mesma transação
 * (CONST IX). Qualquer transição fora da tabela é recusada com `tenancy.transition_not_allowed`.
 */
export const TENANCY_EXCHANGE = 'tenancy.events';

export const ALLOWED_TRANSITIONS: Readonly<Record<TenantState, readonly TenantState[]>> = {
  provisioning: ['active', 'provisioning_failed'],
  provisioning_failed: ['provisioning'],
  active: ['migration_pending', 'suspended'],
  migration_pending: ['active', 'suspended'],
  suspended: ['active', 'archived'],
  archived: ['suspended'],
};

export const canTransition = (from: TenantState, to: TenantState): boolean => ALLOWED_TRANSITIONS[from].includes(to);

/**
 * Tipo do evento de cada transição (tenancy-events.asyncapi.yaml). `migration_pending → active`
 * não tem evento próprio no contrato; publica `reactivated` com `from_state = migration_pending`.
 */
export function eventTypeFor(from: TenantState | null, to: TenantState): string {
  if (to === 'provisioning') return 'tenancy.tenant.provisioning_requested.v1';
  if (to === 'provisioning_failed') return 'tenancy.tenant.provisioning_failed.v1';
  if (to === 'migration_pending') return 'tenancy.tenant.migration_failed.v1';
  if (to === 'suspended') return 'tenancy.tenant.suspended.v1';
  if (to === 'archived') return 'tenancy.tenant.archived.v1';
  return from === 'provisioning' ? 'tenancy.tenant.provisioned.v1' : 'tenancy.tenant.reactivated.v1';
}

export interface Actor {
  readonly type: ActorType;
  /** Identificador técnico, nunca e-mail (data-model.md `tenant_state_transition.actor_id`). */
  readonly id: string;
}

/** O envelope da 001 não tem o tipo `service`: vai como `system`, com o serviço no id. */
const envelopeActor = (a: Actor): Envelope['actor'] => (a.type === 'service' ? { type: 'system', id: `service:${a.id}` } : { type: a.type, id: a.id });

export interface MigrationFailure {
  readonly run_id: string;
  readonly domain: string;
  readonly version: number;
  readonly error_code: string;
}

export interface TransitionInput {
  readonly tenantId: string;
  readonly to: TenantState;
  readonly actor: Actor;
  /** Motivo sem PII (data-model.md `tenant_state_transition.reason`, até 500 caracteres). */
  readonly reason: string;
  readonly correlationId: string;
  /** Motivo principal exibido (data-model.md `tenant.state_reason`). */
  readonly stateReason?: string | null;
  /** Obrigatório para `migration_pending` (payload de `tenancy.tenant.migration_failed.v1`). */
  readonly migrationFailure?: MigrationFailure;
  /** Campos extras do `data` do evento (ex.: `domain_versions`, tenancy-events.asyncapi.yaml). */
  readonly eventData?: Readonly<Record<string, unknown>>;
}

export interface TransitionResult {
  readonly from: TenantState | null;
  readonly to: TenantState;
  readonly eventId: string;
}

function validate(input: Pick<TransitionInput, 'actor' | 'reason'>): void {
  if (input.actor.id.includes('@')) throw new Error('actor.id não pode ser e-mail');
  if (input.reason.length === 0 || input.reason.length > 500) throw new Error('reason deve ter de 1 a 500 caracteres');
}

async function record(
  trx: Transaction<TenancyDb>,
  from: TenantState | null,
  input: Omit<TransitionInput, 'migrationFailure'> & { readonly migrationFailure?: MigrationFailure | undefined },
): Promise<TransitionResult> {
  const now = new Date();
  await trx
    .insertInto('tenancy_tenant_state_transition')
    .values({
      transition_id: uuidToBin(newId()),
      tenant_id: uuidToBin(input.tenantId),
      from_state: from,
      to_state: input.to,
      actor_type: input.actor.type,
      actor_id: input.actor.id,
      reason: input.reason,
      correlation_id: uuidToBin(input.correlationId),
      occurred_at: now,
    })
    .execute();
  const event_type = eventTypeFor(from, input.to);
  const data =
    input.to === 'migration_pending'
      ? { ...(input.migrationFailure as MigrationFailure) }
      : { from_state: from, state: input.to, reason_code: input.stateReason ?? null, ...input.eventData };
  const env = createEnvelope({ event_type, data, correlation_id: input.correlationId, actor: envelopeActor(input.actor), tenant_id: input.tenantId, occurred_at: now });
  await enqueue(trx, DOMAIN, TENANCY_EXCHANGE, env);
  return { from, to: input.to, eventId: env.event_id };
}

/** `— → provisioning`: cria o registro do tenant a partir do pedido de provisionamento. */
export async function createTenant(
  db: Kysely<TenancyDb> | Transaction<TenancyDb>,
  input: Omit<TransitionInput, 'to' | 'migrationFailure' | 'stateReason'> & { readonly synthetic?: boolean | undefined },
): Promise<TransitionResult> {
  validate(input);
  const run = async (trx: Transaction<TenancyDb>) => {
    await trx
      .insertInto('tenancy_tenant')
      .values({ tenant_id: uuidToBin(input.tenantId), schema_name: schemaNameFor(input.tenantId), state: 'provisioning', state_reason: null, synthetic: input.synthetic ?? false, last_migrated_at: null })
      .execute();
    return record(trx, null, { ...input, to: 'provisioning' });
  };
  return 'isTransaction' in db && db.isTransaction ? run(db as Transaction<TenancyDb>) : (db as Kysely<TenancyDb>).transaction().execute(run);
}

/** Transição controlada, com trava da linha do tenant (`FOR UPDATE`). */
export async function transition(db: Kysely<TenancyDb>, input: TransitionInput): Promise<TransitionResult> {
  return db.transaction().execute((trx) => transitionIn(trx, input));
}

/** O mesmo que `transition`, dentro de uma transação já aberta pelo chamador. */
export async function transitionIn(trx: Transaction<TenancyDb>, input: TransitionInput): Promise<TransitionResult> {
  validate(input);
  if (input.to === 'migration_pending' && !input.migrationFailure) throw new Error('migration_pending exige migrationFailure');
  const row = await trx.selectFrom('tenancy_tenant').select('state').where('tenant_id', '=', uuidToBin(input.tenantId)).forUpdate().executeTakeFirst();
  if (!row) throw new AppError('tenancy.tenant_not_found', 404, { vars: { tenant_id: input.tenantId } });
  if (!canTransition(row.state, input.to)) {
    throw new AppError('tenancy.transition_not_allowed', 409, { vars: { from: row.state, to: input.to } });
  }
  await trx
    .updateTable('tenancy_tenant')
    .set({ state: input.to, state_reason: input.stateReason ?? null, updated_at: new Date() })
    .where('tenant_id', '=', uuidToBin(input.tenantId))
    .execute();
  return record(trx, row.state, input);
}

