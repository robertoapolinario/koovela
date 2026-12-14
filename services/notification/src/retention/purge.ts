export interface RetentionRule {
  category:
    | 'invalid_push_tokens'
    | 'inbox_content'
    | 'delivery_logs'
    | 'manage_link_usage';
  retentionDays: number;
  action: 'delete' | 'anonymize';
}

export interface PurgeBatchResult {
  category: RetentionRule['category'];
  deletedCount: number;
}

export interface PurgeStore {
  purgeCategory(
    category: RetentionRule['category'],
    cutoff: Date,
    batchSize: number,
  ): Promise<number>;
}

export interface PurgeMetrics {
  incrementDeleted(category: RetentionRule['category'], count: number): void;
}

/**
 * Retenção e expurgo em lotes (T065, CONST IV).
 * Os prazos são lidos dinamicamente via `getRetentionRules()` (022), sem hardcoded no código.
 */
export async function applyNotificationRetention(
  getRetentionRules: () => Promise<readonly RetentionRule[]>,
  store: PurgeStore,
  metrics: PurgeMetrics,
  opts: { batchSize?: number; now?: Date } = {},
): Promise<PurgeBatchResult[]> {
  const batchSize = opts.batchSize ?? 500;
  const now = opts.now ?? new Date();
  const rules = await getRetentionRules();
  const results: PurgeBatchResult[] = [];

  for (const rule of rules) {
    const cutoff = new Date(now.getTime() - rule.retentionDays * 24 * 60 * 60 * 1000);
    let totalDeleted = 0;

    while (true) {
      const deleted = await store.purgeCategory(rule.category, cutoff, batchSize);
      totalDeleted += deleted;
      if (deleted < batchSize) break;
    }

    if (totalDeleted > 0) {
      metrics.incrementDeleted(rule.category, totalDeleted);
    }
    results.push({ category: rule.category, deletedCount: totalDeleted });
  }

  return results;
}
