import type { Kysely, Selectable } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { EngagementGlobalDb } from '../../db.ts';
import { recordModerationAudit, type AdminCaller } from '../moderation/audit.ts';

export interface ModerationTerms {
  readonly offensive: readonly string[];
  readonly health: readonly string[];
  /** Mínimo de avaliações no dia para o alerta de pico (D66). */
  readonly spike_min: number;
}

export interface TermsVersion extends ModerationTerms {
  readonly version: number;
  readonly created_at: string;
}

const listOf = (v: unknown): string[] => (typeof v === 'string' ? JSON.parse(v) : v) as string[];
const toVersion = (r: Selectable<EngagementGlobalDb['engagement_moderation_terms']>): TermsVersion => ({
  version: r.version,
  offensive: listOf(r.offensive),
  health: listOf(r.health),
  spike_min: r.spike_min,
  created_at: r.created_at.toISOString(),
});

const HISTORY = 50;

/** Da mais nova para a mais antiga; a primeira é a que vale. */
export async function listTermsVersions(global: Kysely<EngagementGlobalDb>, limit = HISTORY): Promise<TermsVersion[]> {
  return (await global.selectFrom('engagement_moderation_terms').selectAll().orderBy('version', 'desc').limit(limit).execute()).map(toVersion);
}

export async function currentTerms(global: Kysely<EngagementGlobalDb>): Promise<TermsVersion> {
  const [current] = await listTermsVersions(global, 1);
  if (!current) throw new Error('triagem sem lista de termos');
  return current;
}

const unique = (terms: readonly string[]): string[] => [...new Set(terms.map((t) => t.trim().toLowerCase()))].filter(Boolean).sort((a, b) => a.localeCompare(b, 'pt-BR'));

/** Grava a versão seguinte. `baseVersion` é a que a pessoa editou: se outra entrou nesse meio-tempo, recusa em vez de desfazer. */
export async function saveTerms(global: Kysely<EngagementGlobalDb>, caller: AdminCaller, baseVersion: number, terms: ModerationTerms, now: Date): Promise<TermsVersion> {
  const next = { version: baseVersion + 1, offensive: unique(terms.offensive), health: unique(terms.health), spike_min: terms.spike_min, created_at: now };
  await global.transaction().execute(async (trx) => {
    const latest = await trx.selectFrom('engagement_moderation_terms').select('version').orderBy('version', 'desc').limit(1).forUpdate().executeTakeFirst();
    if (latest?.version !== baseVersion) throw new AppError('review.terms_changed', 409);
    await trx
      .insertInto('engagement_moderation_terms')
      .values({ ...next, offensive: JSON.stringify(next.offensive), health: JSON.stringify(next.health), created_by: uuidToBin(caller.accountId) })
      .execute();
    await recordModerationAudit(trx, caller, {
      action: 'admin.review.terms.update',
      target: { type: 'engagement_moderation_terms', id: String(next.version) },
      details: { offensive_count: next.offensive.length, health_count: next.health.length, spike_min: next.spike_min },
    });
  });
  return { ...next, created_at: now.toISOString() };
}
