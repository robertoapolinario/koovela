import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue } from '@koovela/platform-outbox';
import { binToUuid } from '@koovela/platform-tenancy';
import { DOMAIN, ENGAGEMENT_EXCHANGE } from '../../domain.ts';
import type { TeamCaller } from '../../http/caller.ts';
import { baseReach, selectBase, type BaseFilter } from '../base/base.ts';
import { inParallel } from '../contacts.ts';
import type { RecordsDeps } from '../reach.ts';
import { parseTags } from '../record/record.ts';

/** O segundo fator vale por 5 minutos, como nas demais ações sensíveis (REQ-ANO-044). */
const STEP_UP_MAX_AGE_SECONDS = 300;
const HEADER = ['nome', 'celular', 'e-mail', 'último atendimento', 'etiquetas'];
/** O Excel em português só separa as colunas com ponto e vírgula e só lê os acentos com o BOM. */
const SEPARATOR = ';';
const BOM = '\uFEFF';

export interface ExportMeta {
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

/** Texto que começa como fórmula ganha apóstrofo, para a planilha não executar o nome de um cliente. */
function cell(value: string | null | undefined): string {
  const text = value ?? '';
  const safe = /^[=+\-@\t\r]/.test(text) && !/^\+\d+$/.test(text) ? `'${text}` : text;
  return /[";\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Exporta a base inteira do negócio, sem anotações nem alertas; só o Proprietário (P11; REQ-ANO-044). */
export async function exportConsumerBase(deps: RecordsDeps, caller: TeamCaller, filter: BaseFilter, meta: ExportMeta): Promise<{ filename: string; csv: string; rows: number }> {
  if (caller.actorKind === 'support' || !caller.roles.includes('owner')) throw new AppError('authz.forbidden', 403);
  const now = deps.now?.() ?? new Date();
  const reach = await baseReach(deps, caller, filter);
  if (now.getTime() / 1000 - (caller.authTime ?? 0) > STEP_UP_MAX_AGE_SECONDS) throw new AppError('identity.step_up_required', 403);

  const { rows } = await selectBase(deps, reach, filter, null);
  const day = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', dateStyle: 'short' });
  const lines = await inParallel(rows, async (r) => {
    // Celular e e-mail completos não ficam guardados aqui: vêm da 003 na hora.
    const contact = await deps.ports().consumer(binToUuid(r.consumer_id));
    return [contact?.name, contact?.phone, contact?.email, r.last_visit_at && day.format(r.last_visit_at), parseTags(r.tags).join(', ')].map(cell).join(SEPARATOR);
  });

  await reach.tdb.transaction().execute(async (trx) => {
    await record(trx, DOMAIN, {
      category: 'tenant_admin',
      action: 'consumer_base.export',
      result: 'allowed',
      actor: { id: caller.accountId, profile: 'owner' },
      tenantId: caller.tenantId,
      target: { type: 'consumer_base', id: reach.businessId },
      ip: meta.ip,
      requestId: meta.requestId,
      correlationId: meta.correlationId,
      details: { rows: rows.length },
    });
    await enqueue(
      trx,
      DOMAIN,
      ENGAGEMENT_EXCHANGE,
      createEnvelope({
        event_type: 'engagement.customer_base.exported.v1',
        tenant_id: caller.tenantId,
        actor: { type: 'user', id: caller.accountId },
        correlation_id: meta.correlationId,
        data: { business_id: reach.businessId, actor_id: caller.accountId, rows: rows.length },
      }),
    );
  });
  return { filename: `clientes-${now.toISOString().slice(0, 10)}.csv`, csv: `${BOM}${[HEADER.join(SEPARATOR), ...lines].join('\r\n')}\r\n`, rows: rows.length };
}
