import { createHash } from 'node:crypto';
import type { DomainJob } from '@koovela/platform-runtime';
import { uuidToBin } from '@koovela/platform-tenancy';
import { loadSettings } from '../settings.ts';
import { listTenantIds } from '../tenant-db.ts';
import type { DeliverDeps } from './deliver-types.ts';
import {
  runOwnerDailyDigest,
  type OwnerDigestBranchConfig,
  type OwnerDigestEmailSender,
  type OwnerDigestSummary,
} from './owner-digest.ts';

const DIGEST_CONSUMER = 'notification.owner_daily_digest';
const CANCELLED_STATES = new Set(['CANCELADO', 'CANCELADO_CLIENTE', 'CANCELADO_NEGOCIO', 'CANCELLED']);
const NO_SHOW_STATES = new Set(['FALTA', 'NAO_COMPARECEU', 'NO_SHOW']);

export interface OwnerDigestJobDeps {
  readonly loadBranches: () => Promise<readonly OwnerDigestBranchConfig[]>;
  readonly getSummary: (tenantId: string, branchId: string) => Promise<OwnerDigestSummary>;
  readonly sender: OwnerDigestEmailSender;
  readonly now?: (() => Date) | undefined;
}

function localDateKey(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '0000';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Monta as dependências reais do resumo diário a partir das dependências que o worker constrói ao subir
 * (`deliveryFromConfig`). Garante envio único por filial e dia local via `notification_inbox`.
 */
export async function runOwnerDailyDigestForTenants(
  deps: DeliverDeps,
  tenantIds: readonly string[],
): Promise<number> {
  if (!deps.staff) throw new Error('contatos da equipe não configurados para o resumo diário');
  const now = deps.now?.() ?? new Date();
  let totalSent = 0;

  for (const tenantId of tenantIds) {
    const tdb = deps.spaces.tenant(tenantId);
    const settings = await loadSettings(tdb);
    if (!settings.ownerDailyDigest) continue;

    const businesses = await deps.ports.businesses(tenantId);
    const branches: OwnerDigestBranchConfig[] = [];
    const tzByBranch = new Map<string, string>();
    const eventIdByBranch = new Map<string, string>();

    for (const biz of businesses) {
      for (const br of biz.branches) {
        const recipients = await deps.staff.recipients({ tenantId, branchId: br.branch_id, professionalId: null });
        const owners = recipients.filter((r) => r.role === 'owner' && r.email);
        if (owners.length === 0) continue;
        tzByBranch.set(br.branch_id, br.timezone);
        const dayKey = localDateKey(now, br.timezone);
        eventIdByBranch.set(br.branch_id, createHash('sha256').update(`${br.branch_id}:${dayKey}`).digest('hex').slice(0, 36));
        for (const owner of owners) {
          branches.push({
            tenantId,
            branchId: br.branch_id,
            branchName: br.name,
            timezone: br.timezone,
            ownerEmail: owner.email,
            ownerDailyDigest: true,
          });
        }
      }
    }

    if (branches.length === 0) continue;

    const summaryCache = new Map<string, OwnerDigestSummary>();
    const getSummary = async (tid: string, branchId: string): Promise<OwnerDigestSummary> => {
      const cached = summaryCache.get(branchId);
      if (cached) return cached;
      const tz = tzByBranch.get(branchId) ?? 'America/Sao_Paulo';
      const todayKey = localDateKey(now, tz);
      const rows = await deps.spaces
        .tenant(tid)
        .selectFrom('notification_appointment_ref')
        .select(['state', 'start_at'])
        .where('branch_id', '=', uuidToBin(branchId))
        .execute();
      const todays = rows.filter((r) => localDateKey(new Date(r.start_at), tz) === todayKey);
      const summary: OwnerDigestSummary = {
        appointmentsCount: todays.length,
        cancelledCount: todays.filter((r) => CANCELLED_STATES.has(r.state)).length,
        noShowCount: todays.filter((r) => NO_SHOW_STATES.has(r.state)).length,
        revenueCents: 0n,
      };
      summaryCache.set(branchId, summary);
      return summary;
    };

    const emailSender: OwnerDigestEmailSender = {
      async sendDigestEmail(to, subject, body) {
        if (!deps.senders.email) throw new Error('provedor de e-mail não configurado para o resumo diário');
        const branch = branches.find((b) => b.ownerEmail === to);
        const dayKey = localDateKey(now, branch?.timezone ?? 'America/Sao_Paulo');
        const ref = `digest:${branch?.branchId ?? tenantId}:${dayKey}`;
        const claimId = eventIdByBranch.get(branch?.branchId ?? '') ?? ref.slice(0, 36);
        const claimed = await tdb
          .insertInto('notification_inbox')
          .ignore()
          .values({ consumer: DIGEST_CONSUMER, event_id: claimId })
          .executeTakeFirst();
        if (Number(claimed.numInsertedOrUpdatedRows ?? 0n) === 0) return;
        await deps.senders.email.send({ to, subject, text: body, ref });
      },
    };

    const result = await runOwnerDailyDigest(branches, getSummary, emailSender, now);
    totalSent += result.sentBranchIds.length;
  }

  return totalSent;
}

function isDeliverDeps(v: unknown): v is DeliverDeps {
  return Boolean(v && typeof v === 'object' && 'spaces' in v && 'ports' in v && 'senders' in v);
}

/**
 * Job horário que executa o resumo diário ao Proprietário por fuso da filial (T044, REQ-NOT-052).
 * Aceita `OwnerDigestJobDeps` direto (testes unitários) ou `() => DeliverDeps` (como `workers` sobe).
 * Nunca retorna 0 em silêncio quando faltam dependências.
 */
export function ownerDailyDigestJob(
  deps: OwnerDigestJobDeps | (() => OwnerDigestJobDeps | DeliverDeps),
): DomainJob {
  return {
    name: 'owner-daily-digest',
    everyMs: 3_600_000,
    run: async (db) => {
      const resolved = typeof deps === 'function' ? deps() : deps;
      if (!resolved) throw new Error('dependências do resumo diário não configuradas');
      if (isDeliverDeps(resolved)) {
        const tenantIds = await listTenantIds(db);
        return runOwnerDailyDigestForTenants(resolved, tenantIds);
      }
      const branches = await resolved.loadBranches();
      if (branches.length === 0) return 0;
      const result = await runOwnerDailyDigest(
        branches,
        resolved.getSummary,
        resolved.sender,
        resolved.now?.() ?? new Date(),
      );
      return result.sentBranchIds.length;
    },
  };
}
