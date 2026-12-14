export type UsageChannel = 'sms' | 'whatsapp' | 'email' | 'push';

export interface DailyUsageRecord {
  tenantId: string;
  date: string; // YYYY-MM-DD
  channel: UsageChannel;
  sent: number;
  billable: number;
  dailyMax: number;
  threshold80Notified: boolean;
}

export interface UsageCheckResult {
  allowed: boolean;
  action: 'send' | 'defer_or_fallback';
  usage: DailyUsageRecord;
  thresholdReachedEvent?: {
    type: 'notification.quota.threshold_reached.v1';
    tenantId: string;
    channel: UsageChannel;
    used: number;
    dailyMax: number;
    ratio: number;
  };
  limitAlert: boolean;
}

/**
 * Limites e medição de uso diário por tenant e canal (T049, REQ-NOT-062/063, SC-008).
 */
export class NotificationUsageTracker {
  private readonly records = new Map<string, DailyUsageRecord>();
  private readonly defaultDailyMax: Record<UsageChannel, number>;

  constructor(defaultDailyMax: Partial<Record<UsageChannel, number>> = {}) {
    this.defaultDailyMax = {
      sms: defaultDailyMax.sms ?? 100,
      whatsapp: defaultDailyMax.whatsapp ?? 100,
      email: defaultDailyMax.email ?? 1000,
      push: defaultDailyMax.push ?? 10000,
    };
  }

  private key(tenantId: string, date: string, channel: UsageChannel): string {
    return `${tenantId}:${date}:${channel}`;
  }

  setDailyMax(tenantId: string, date: string, channel: UsageChannel, dailyMax: number): void {
    const rec = this.getOrCreate(tenantId, date, channel);
    rec.dailyMax = dailyMax;
  }

  getOrCreate(tenantId: string, date: string, channel: UsageChannel): DailyUsageRecord {
    const k = this.key(tenantId, date, channel);
    let rec = this.records.get(k);
    if (!rec) {
      rec = {
        tenantId,
        date,
        channel,
        sent: 0,
        billable: 0,
        dailyMax: this.defaultDailyMax[channel],
        threshold80Notified: false,
      };
      this.records.set(k, rec);
    }
    return rec;
  }

  recordAttempt(
    tenantId: string,
    date: string,
    channel: UsageChannel,
    opts: { urgent?: boolean; billable?: boolean } = {},
  ): UsageCheckResult {
    const rec = this.getOrCreate(tenantId, date, channel);
    const isUrgent = opts.urgent ?? false;

    if (!isUrgent && rec.sent >= rec.dailyMax) {
      return {
        allowed: false,
        action: 'defer_or_fallback',
        usage: { ...rec },
        limitAlert: true,
      };
    }

    rec.sent += 1;
    if (opts.billable ?? (channel === 'sms' || channel === 'whatsapp')) {
      rec.billable += 1;
    }

    const ratio = rec.dailyMax > 0 ? rec.sent / rec.dailyMax : 0;
    let thresholdReachedEvent: UsageCheckResult['thresholdReachedEvent'];

    if (ratio >= 0.8 && !rec.threshold80Notified) {
      rec.threshold80Notified = true;
      thresholdReachedEvent = {
        type: 'notification.quota.threshold_reached.v1',
        tenantId,
        channel,
        used: rec.sent,
        dailyMax: rec.dailyMax,
        ratio,
      };
    }

    return {
      allowed: true,
      action: 'send',
      usage: { ...rec },
      ...(thresholdReachedEvent ? { thresholdReachedEvent } : {}),
      limitAlert: false,
    };
  }

  getTenantUsage(tenantId: string, date?: string): DailyUsageRecord[] {
    const out: DailyUsageRecord[] = [];
    for (const rec of this.records.values()) {
      if (rec.tenantId !== tenantId) continue;
      if (date && rec.date !== date) continue;
      out.push({ ...rec });
    }
    return out;
  }
}
