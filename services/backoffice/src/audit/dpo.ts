import type { Kysely } from 'kysely';
import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { BackofficeDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import type { Viewer } from './search.ts';

/**
 * Acesso temporário do encarregado de dados à trilha (spec 004, REQ-AUD-023): o SRE concede por prazo
 * fixo (até 72 h), com justificativa; a concessão fica na própria trilha (`audit.dpo_temporary_access`)
 * e expira sozinha. Com ela vigente, a conta vê a trilha como o SRE.
 */
export async function grantDpoAccess(db: Kysely<BackofficeDb>, v: Viewer, input: { readonly accountId: string; readonly hours: number; readonly justification: string }, now = new Date()): Promise<{ grant_id: string; expires_at: string }> {
  if (v.profile !== 'sre') throw new AppError('authz.forbidden', 403);
  const j = input.justification.trim();
  if (j.length < 10 || j.length > 500) throw new AppError('audit.justification_required', 400);
  if (!Number.isInteger(input.hours) || input.hours < 1 || input.hours > 72 || input.accountId === v.accountId) throw new AppError('audit.dpo_grant_invalid', 400);
  const id = newId();
  const expires = new Date(now.getTime() + input.hours * 3_600_000);
  await db.transaction().execute(async (trx) => {
    await trx.insertInto('backoffice_dpo_grant').values({ grant_id: uuidToBin(id), account_id: uuidToBin(input.accountId), granted_by: uuidToBin(v.accountId), justification: j, created_at: now, expires_at: expires }).execute();
    await record(trx, DOMAIN, {
      category: 'management',
      action: 'audit.dpo_temporary_access',
      result: 'allowed',
      actor: { id: v.accountId, profile: 'sre' },
      target: { type: 'platform_admin', id: input.accountId },
      justification: j,
      ip: v.ip,
      requestId: v.requestId,
      correlationId: v.correlationId,
      details: { hours: input.hours },
      occurredAt: now,
    });
  });
  return { grant_id: id, expires_at: expires.toISOString() };
}
