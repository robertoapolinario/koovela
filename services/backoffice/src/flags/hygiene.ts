import type { Kysely } from 'kysely';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { BACKOFFICE_EXCHANGE } from '../audit/verify.ts';
import type { BackofficeDb, FlagState } from '../db.ts';
import { DOMAIN } from '../domain.ts';

/**
 * Higiene semanal das flags (spec 004, T059; REQ-FLG-014; data-model.md
 * `backoffice_feature_flag.last_evaluated_at`, `backoffice_feature_flag.state`):
 *   - `last_evaluated_at` vem do último uso que a borda grava no Redis (no máximo uma vez por minuto);
 *   - `release` com data de remoção passada → `expired`;
 *   - sem avaliação há 30 dias (e criada há mais de 30) → `unused`; voltou a ser usada → `active`;
 *   - `removed` não volta. Cada mudança de estado vira evento e aviso ao responsável (alerta
 *     `FlagsExpired`, até a spec 011 entregar a notificação direta).
 */
export interface HygieneReport {
  readonly expired: string[];
  readonly unused: string[];
  readonly reactivated: string[];
}

const DAY = 86_400_000;

export async function runHygiene(deps: { readonly db: Kysely<BackofficeDb>; readonly lastUse: (key: string) => Promise<Date | null>; readonly now?: () => Date }): Promise<HygieneReport> {
  const now = deps.now?.() ?? new Date();
  const report: HygieneReport = { expired: [], unused: [], reactivated: [] };
  const flags = await deps.db.selectFrom('backoffice_feature_flag').selectAll().where('state', '!=', 'removed').execute();
  for (const f of flags) {
    const used = (await deps.lastUse(f.flag_key).catch(() => null)) ?? (f.last_evaluated_at ? new Date(f.last_evaluated_at) : null);
    const created = await deps.db.selectFrom('backoffice_feature_flag_version').select((e) => e.fn.min('created_at').as('c')).where('flag_key', '=', f.flag_key).executeTakeFirst();
    const age = created?.c ? now.getTime() - new Date(created.c as unknown as Date).getTime() : 0;
    const expired = f.type === 'release' && f.remove_by && new Date(f.remove_by).getTime() < now.getTime();
    const idle = age > 30 * DAY && (!used || now.getTime() - used.getTime() > 30 * DAY);
    const next: FlagState = expired ? 'expired' : idle ? 'unused' : 'active';
    if (next !== f.state || (used && (!f.last_evaluated_at || used > new Date(f.last_evaluated_at)))) {
      await deps.db.transaction().execute(async (trx) => {
        await trx.updateTable('backoffice_feature_flag').set({ state: next, last_evaluated_at: used, updated_at: now }).where('flag_key', '=', f.flag_key).execute();
        if (next !== f.state) {
          await enqueue(trx, DOMAIN, BACKOFFICE_EXCHANGE, createEnvelope({ event_type: `backoffice.feature_flag.${next === 'active' ? 'reactivated' : next}.v1`, data: { flag_key: f.flag_key, environment: 'production', version: Number(f.version), previous_version: null, affected_tenants: 0, owner: f.owner, remove_by: f.remove_by ? new Date(f.remove_by).toISOString().slice(0, 10) : null }, correlation_id: newId(), actor: { type: 'system', id: DOMAIN }, tenant_id: null }));
        }
      });
      if (next !== f.state) (next === 'expired' ? report.expired : next === 'unused' ? report.unused : report.reactivated).push(f.flag_key);
    }
  }
  return report;
}

/** Contagem por estado para a métrica `backoffice_flags{state}` (alerta FlagsExpired). */
export async function flagStates(db: Kysely<BackofficeDb>): Promise<Record<string, number>> {
  const rows = await db.selectFrom('backoffice_feature_flag').select(['state', (e) => e.fn.countAll<number>().as('n')]).groupBy('state').execute();
  return Object.fromEntries(rows.map((r) => [r.state, Number(r.n)]));
}
