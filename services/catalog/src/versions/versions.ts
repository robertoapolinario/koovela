import type { VersionStatus } from '../db.ts';

/**
 * Motor genérico de versões imutáveis (T008; REQ-CAT-020/021, SC-003):
 * - versão com `valid_from <= now` nasce `current` (e as anteriores passam a `superseded`);
 * - versão com `valid_from > now` nasce `scheduled`;
 * - segunda mudança com exatamente o mesmo `valid_from` futuro deixa a anterior `replaced`;
 * - resolução em `at` devolve a última versão não `replaced` com `valid_from <= at`.
 */
export interface VersionRecord {
  readonly id: string;
  readonly number: number;
  readonly valid_from: Date;
  readonly status: VersionStatus;
  readonly created_at: Date;
}

export interface VersionInsertPlan {
  readonly nextNumber: number;
  readonly newStatus: 'scheduled' | 'current';
  readonly supersededIds: readonly string[];
  readonly replacedIds: readonly string[];
}

export function planVersionInsert(
  existing: readonly VersionRecord[],
  opts: { readonly validFrom: Date; readonly now: Date },
): VersionInsertPlan {
  const maxNum = existing.reduce((m, r) => (r.number > m ? r.number : m), 0);
  const nextNumber = maxNum + 1;
  const vfMs = opts.validFrom.getTime();
  const nowMs = opts.now.getTime();

  const replacedIds = existing
    .filter((r) => r.status === 'scheduled' && r.valid_from.getTime() === vfMs)
    .map((r) => r.id);

  if (vfMs <= nowMs) {
    // Mudança imediata ou retroativa: substitui qualquer `current` e cancela `scheduled` anteriores a `vfMs`.
    const supersededIds = existing.filter((r) => r.status === 'current').map((r) => r.id);
    const sameOrPastScheduled = existing
      .filter((r) => r.status === 'scheduled' && r.valid_from.getTime() <= vfMs && !replacedIds.includes(r.id))
      .map((r) => r.id);
    return {
      nextNumber,
      newStatus: 'current',
      supersededIds: [...supersededIds, ...sameOrPastScheduled],
      replacedIds,
    };
  }

  return {
    nextNumber,
    newStatus: 'scheduled',
    supersededIds: [],
    replacedIds,
  };
}

export function resolveVersionAt<T extends VersionRecord>(versions: readonly T[], at: Date): T | undefined {
  const atMs = at.getTime();
  let winner: T | undefined;
  for (const r of versions) {
    if (r.status === 'replaced') continue;
    if (r.valid_from.getTime() > atMs) continue;
    if (!winner) {
      winner = r;
      continue;
    }
    const rVf = r.valid_from.getTime();
    const wVf = winner.valid_from.getTime();
    if (rVf > wVf || (rVf === wVf && r.number > winner.number)) {
      winner = r;
    }
  }
  return winner;
}

export function activateDueVersions(
  versions: readonly VersionRecord[],
  now: Date,
): { readonly id: string; readonly status: VersionStatus }[] {
  const target = resolveVersionAt(versions, now);
  if (!target || target.status === 'current') return [];
  const updates: { readonly id: string; readonly status: VersionStatus }[] = [];
  for (const r of versions) {
    if (r.id !== target.id && (r.status === 'current' || (r.status === 'scheduled' && r.valid_from.getTime() <= now.getTime()))) {
      updates.push({ id: r.id, status: 'superseded' });
    }
  }
  updates.push({ id: target.id, status: 'current' });
  return updates;
}
