import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { DOMAIN, ENGAGEMENT_EXCHANGE } from '../../domain.ts';
import type { TeamCaller } from '../../http/caller.ts';
import { listConsumerBase, type BaseServiceDeps } from '../base/base.ts';

/** Reautenticação exigida nos últimos 5 minutos para exportação da base (REQ-ANO-044). */
export const EXPORT_REAUTH_MAX_AGE_SECONDS = 300;

export interface ExportMeta {
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
  readonly now?: (() => Date) | undefined;
}

function csvCell(val: string | number | boolean | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replaceAll('"', '""')}"`;
  }
  return s;
}

/**
 * Exportação da base de consumidores (spec 020 US6, T037; REQ-ANO-044).
 * - Somente o Proprietário (`owner`).
 * - Exige reautenticação recente (`auth_time` dentro de 5 min).
 * - NUNCA inclui anotações de atendimento nem conteúdo de alertas.
 * - Registra auditoria e evento `engagement.customer_base.exported.v1`.
 */
export async function exportConsumerBase(
  deps: BaseServiceDeps,
  caller: TeamCaller,
  input: { readonly businessId?: string | undefined; readonly branchId?: string | undefined },
  meta: ExportMeta,
): Promise<{ filename: string; content_type: string; csv: string; row_count: number }> {
  const check = await deps.enabled();
  if (!check(caller.tenantId)) throw new AppError('platform.not_found', 404);
  if (caller.actorKind === 'support' || !caller.roles.includes('owner')) {
    throw new AppError('authz.forbidden', 403);
  }
  const nowSec = Math.floor((meta.now?.() ?? new Date()).getTime() / 1000);
  if (!caller.authTime || nowSec - caller.authTime > EXPORT_REAUTH_MAX_AGE_SECONDS) {
    throw new AppError('auth.reauth_required', 401);
  }

  const { items } = await listConsumerBase(deps, caller, { businessId: input.businessId, branchId: input.branchId, limit: 200 });
  const header = ['consumer_id', 'display_name', 'phone_masked', 'preferred_name', 'visits_12m', 'no_shows_12m', 'last_visit_at'].join(',');
  const lines = items.map((r) =>
    [r.consumer_id, r.display_name, r.phone_masked, r.preferred_name, r.visits_12m, r.no_shows_12m, r.last_visit_at].map(csvCell).join(','),
  );
  const csv = [header, ...lines].join('\n');

  const tdb = deps.spaces.tenant(caller.tenantId);
  await tdb.transaction().execute(async (trx) => {
    await record(trx, DOMAIN, {
      category: 'tenant_admin',
      action: 'consumer_base.export',
      result: 'allowed',
      actor: { id: caller.accountId, profile: 'owner' },
      tenantId: caller.tenantId,
      target: { type: 'consumer_base', id: input.businessId ?? caller.tenantId },
      ip: meta.ip,
      requestId: meta.requestId,
      correlationId: meta.correlationId,
      details: { row_count: items.length },
    });
    const env = createEnvelope({
      event_type: 'engagement.customer_base.exported.v1',
      tenant_id: caller.tenantId,
      actor: { type: 'user', id: caller.accountId },
      correlation_id: meta.correlationId || newId(),
      data: {
        business_id: input.businessId ?? null,
        row_count: items.length,
      },
    });
    await enqueue(trx, DOMAIN, ENGAGEMENT_EXCHANGE, env);
  });

  return {
    filename: 'clientes-koovela.csv',
    content_type: 'text/csv; charset=utf-8',
    csv,
    row_count: items.length,
  };
}
