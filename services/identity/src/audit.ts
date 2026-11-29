import type { Kysely, Transaction } from 'kysely';
import { record, type AuditProfile } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import type { IdentityDb } from './db.ts';

/**
 * Trilha de auditoria do `identity` (spec 004, T067; REQ-AUD-001..004): cada ação da matriz com
 * `audit_category` grava o registro no `identity_outbox`, na transação da ação; o relay leva à trilha
 * central. A rota monta o contexto (ator, IP, requisição) e o domínio acrescenta alvo e detalhes. Sem
 * contexto (chamada interna sem requisição, testes antigos), nada é gravado aqui: o teste gerado de
 * cobertura exige o registro em toda ação com rota.
 */
export interface IdentityAudit {
  readonly actorId: string;
  readonly profile: AuditProfile;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
  readonly tenantId?: string | null | undefined;
  readonly supportSessionId?: string | null | undefined;
  readonly justification?: string | null | undefined;
  readonly idempotencyKey?: string | null | undefined;
}

/** Ator das ações sem pessoa (CLI de bootstrap, convite do primeiro Proprietário). */
export const SYSTEM_ACTOR = '00000000-0000-5000-8000-000000000001';

export async function recordIdentityAudit(
  trx: Transaction<IdentityDb> | Kysely<IdentityDb>,
  audit: IdentityAudit | undefined,
  e: { readonly action: string; readonly target?: { readonly type: string; readonly id: string } | null; readonly tenantId?: string | null; readonly profile?: AuditProfile; readonly details?: Record<string, unknown> },
): Promise<void> {
  if (!audit) return;
  const category = matrix.actions[e.action]?.audit_category;
  if (!category) throw new Error(`ação ${e.action} sem audit_category na matriz`);
  await record(trx as never, 'identity', {
    category,
    action: e.action,
    result: 'allowed',
    actor: { id: audit.actorId, profile: e.profile ?? audit.profile },
    tenantId: e.tenantId ?? audit.tenantId ?? null,
    supportSessionId: audit.supportSessionId ?? null,
    target: e.target ?? null,
    justification: audit.justification ?? null,
    ip: audit.ip,
    requestId: audit.requestId,
    correlationId: audit.correlationId,
    idempotencyKey: audit.idempotencyKey ?? null,
    details: e.details,
  });
}
