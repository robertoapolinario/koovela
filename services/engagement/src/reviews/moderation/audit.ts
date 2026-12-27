import type { Kysely, Transaction } from 'kysely';
import { record } from '@koovela/platform-audit';
import { matrix } from '@koovela/platform-authz';
import { DOMAIN } from '../../domain.ts';

/** Pessoa da Gestão com o perfil Suporte. */
export interface AdminCaller {
  readonly accountId: string;
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

interface Entry {
  readonly action: 'admin.review.moderate' | 'admin.review.terms.update';
  readonly target: { readonly type: string; readonly id: string };
  readonly tenantId?: string;
  readonly justification?: string;
  readonly details?: Record<string, unknown>;
}

/** Registro na trilha, na transação da ação (REQ-AVA-033; REQ-AUD-003). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function recordModerationAudit(trx: Transaction<any> | Kysely<any>, caller: AdminCaller, e: Entry): Promise<void> {
  const category = matrix.actions[e.action]?.audit_category;
  if (!category) throw new Error(`ação ${e.action} sem audit_category na matriz`);
  await record(trx, DOMAIN, {
    category,
    action: e.action,
    result: 'allowed',
    actor: { id: caller.accountId, profile: 'support' },
    tenantId: e.tenantId ?? null,
    target: e.target,
    justification: e.justification ?? null,
    ip: caller.ip,
    requestId: caller.requestId,
    correlationId: caller.correlationId,
    ...(e.details ? { details: e.details } : {}),
  });
}
