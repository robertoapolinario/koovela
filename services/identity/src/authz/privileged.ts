import type { Kysely } from 'kysely';
import { newId } from '@koovela/platform-outbox';
import { createHash } from 'node:crypto';
import { enqueueAuditRecord, type AuditRecordV1 } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { binToUuid, uuidToBin, type ActorContext } from '@koovela/platform-tenancy';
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

const PROFILES = ['owner', 'manager', 'receptionist', 'professional', 'support', 'finance_ops', 'growth', 'sre', 'consumer'] as const;

/**
 * Linha do registro provisório da 003 no formato `audit-record.v1` (spec 004, T019; REQ-AUD-007):
 * `audit_id` = `action_id`; a categoria vem da matriz (ou `support`, em sessão de suporte).
 */
export function toAuditRecordV1(r: IdentityDb['identity_privileged_action_log']): AuditRecordV1 {
  const profile = r.actor_profile.split(',').find((p): p is (typeof PROFILES)[number] => (PROFILES as readonly string[]).includes(p));
  const requestId = UUID.test(r.request_id) ? r.request_id : uuidv5Of(`request:${r.request_id}`);
  const category = r.support_session_id ? 'support' : (matrix.actions[r.action]?.audit_category ?? 'management');
  return {
    audit_id: binToUuid(r.action_id),
    occurred_at: r.occurred_at.toISOString(),
    category,
    action: /^[a-z_]+(\.[a-z_]+)+$/.test(r.action) ? r.action : 'identity.legacy_action',
    result: r.result,
    actor: { id: binToUuid(r.actor_account_id), profile: r.support_session_id ? 'support' : (profile ?? 'none') },
    tenant_id: r.tenant_id ? binToUuid(r.tenant_id) : null,
    support_session_id: r.support_session_id ? binToUuid(r.support_session_id) : null,
    target: r.target_type ? { type: r.target_type, ...(r.target_id ? { id: r.target_id } : {}) } : null,
    justification: r.justification,
    ip: r.ip,
    request_id: requestId,
    correlation_id: requestId,
    source_domain: 'identity',
    details: { migrated_from: 'identity_privileged_action_log' },
  };
}

/** Publica os registros provisórios na trilha, na ordem original (T019). Repetir não duplica. */
export async function publishProvisionalAudit(db: Kysely<IdentityDb>): Promise<{ exported: number }> {
  const rows = await db.selectFrom('identity_privileged_action_log').selectAll().orderBy('occurred_at').orderBy('action_id').execute();
  for (let i = 0; i < rows.length; i += 200) {
    const batch = rows.slice(i, i + 200);
    await db.transaction().execute(async (trx) => {
      for (const r of batch) await enqueueAuditRecord(trx, 'identity', toAuditRecordV1(r));
    });
  }
  return { exported: rows.length };
}

function uuidv5Of(name: string): string {
  const h = createHash('sha1').update(Buffer.concat([uuidToBin('6c1b6a37-6a0f-5f2e-9f4a-0d6f1b2c3a4d'), Buffer.from(name, 'utf8')])).digest().subarray(0, 16);
  h[6] = ((h[6] as number) & 0x0f) | 0x50;
  h[8] = ((h[8] as number) & 0x3f) | 0x80;
  return binToUuid(h);
}
