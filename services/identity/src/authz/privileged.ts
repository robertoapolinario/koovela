import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin, type ActorContext } from '@koovela/platform-tenancy';
import type { IdentityDb } from '../db.ts';

/**
 * Registro de ação privilegiada (spec 003, T045; REQ-IDN-061/080; data-model.md
 * `privileged_action_log.*`): append-only (o `svc_identity` só tem INSERT/SELECT). O gateway grava
 * toda ação com `audit_category` na matriz, permitida ou negada, antes de repassar. Na spec 004 o registro
 * passa para a trilha encadeada.
 */
export interface PrivilegedEntry {
  readonly action: string;
  readonly result: 'allowed' | 'denied';
  readonly ip: string;
  readonly request_id: string;
  readonly target_type?: string | undefined;
  readonly target_id?: string | undefined;
  readonly justification?: string | undefined;
  /** Perfil ou papel que respondeu pela decisão (ex.: owner, sre). */
  readonly profile: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function recordPrivileged(db: Kysely<IdentityDb>, actor: ActorContext, agentAccountId: string, e: PrivilegedEntry, now = new Date()): Promise<string> {
  const id = newId();
  await db
    .insertInto('identity_privileged_action_log')
    .values({
      action_id: uuidToBin(id),
      actor_account_id: uuidToBin(agentAccountId),
      actor_profile: e.profile.slice(0, 32),
      support_session_id: actor.support_session_id ? uuidToBin(actor.support_session_id) : actor.kind === 'support' ? uuidToBin(actor.subject_id) : null,
      action: e.action.slice(0, 96),
      target_type: e.target_type?.slice(0, 32) ?? null,
      target_id: e.target_id && UUID.test(e.target_id) ? e.target_id : null,
      tenant_id: actor.tenant_id ? uuidToBin(actor.tenant_id) : null,
      justification: e.justification?.slice(0, 500) ?? null,
      ip: e.ip.slice(0, 45),
      request_id: e.request_id.slice(0, 64),
      occurred_at: now,
      result: e.result,
    })
    .execute();
  return id;
}
