import type { DomainJob } from '@koovela/platform-runtime';
import {
  runOwnerDailyDigest,
  type OwnerDigestBranchConfig,
  type OwnerDigestEmailSender,
  type OwnerDigestSummary,
} from './owner-digest.ts';

export interface OwnerDigestJobDeps {
  readonly loadBranches: () => Promise<readonly OwnerDigestBranchConfig[]>;
  readonly getSummary: (tenantId: string, branchId: string) => Promise<OwnerDigestSummary>;
  readonly sender: OwnerDigestEmailSender;
  readonly now?: (() => Date) | undefined;
}

/**
 * Job horário que executa o resumo diário ao Proprietário por fuso da filial (T044, REQ-NOT-052).
 * `runOwnerDailyDigest` filtra apenas as filiais com `ownerDailyDigest === true` cuja hora local
 * coincide com `digestHour` (padrão 20h).
 */
export function ownerDailyDigestJob(deps?: OwnerDigestJobDeps | (() => OwnerDigestJobDeps)): DomainJob {
  return {
    name: 'owner-daily-digest',
    everyMs: 3_600_000,
    run: async () => {
      const resolved = typeof deps === 'function' ? deps() : deps;
      if (!resolved) return 0;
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
