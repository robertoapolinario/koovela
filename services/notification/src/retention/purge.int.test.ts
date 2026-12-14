import { describe, expect, it } from 'vitest';
import { applyNotificationRetention, type RetentionRule } from './purge.ts';

describe('notification retention purge (T065)', () => {
  it('purges expired records in batches using rules from getRetentionRules and records metrics', async () => {
    const rules: RetentionRule[] = [
      { category: 'invalid_push_tokens', retentionDays: 30, action: 'delete' },
      { category: 'inbox_content', retentionDays: 90, action: 'delete' },
      { category: 'delivery_logs', retentionDays: 365, action: 'delete' },
      { category: 'manage_link_usage', retentionDays: 90, action: 'delete' },
    ];

    const now = new Date('2026-12-14T00:00:00Z');
    const counts: Record<string, number> = {
      invalid_push_tokens: 3,
      inbox_content: 2,
      delivery_logs: 0,
      manage_link_usage: 1,
    };
    const metricsRecorded: Array<{ category: string; count: number }> = [];

    const results = await applyNotificationRetention(
      async () => rules,
      {
        async purgeCategory(category, _cutoff, batchSize) {
          const remaining = counts[category] ?? 0;
          const take = Math.min(remaining, batchSize);
          counts[category] = remaining - take;
          return take;
        },
      },
      {
        incrementDeleted(category, count) {
          metricsRecorded.push({ category, count });
        },
      },
      { batchSize: 2, now },
    );

    expect(results).toEqual([
      { category: 'invalid_push_tokens', deletedCount: 3 },
      { category: 'inbox_content', deletedCount: 2 },
      { category: 'delivery_logs', deletedCount: 0 },
      { category: 'manage_link_usage', deletedCount: 1 },
    ]);
    expect(metricsRecorded).toEqual([
      { category: 'invalid_push_tokens', count: 3 },
      { category: 'inbox_content', count: 2 },
      { category: 'manage_link_usage', count: 1 },
    ]);
  });
});
