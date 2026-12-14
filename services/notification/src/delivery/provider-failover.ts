export type ChannelProviderChannel = 'sms' | 'email' | 'push' | 'whatsapp';

export interface ProviderSample {
  timestampMs: number;
  success: boolean;
}

export interface FailoverDecision {
  provider: string;
  failedOver: boolean;
  failureRate: number;
  alertEmitted: boolean;
}

/**
 * Troca automática de provedor por taxa de falha (T048, REQ-NOT-061).
 * Se a taxa de falha nos últimos 5 minutos ultrapassar 10% (com mínimo de amostras),
 * alterna para o provedor secundário e sinaliza alerta.
 */
export class ProviderFailoverMonitor {
  private readonly samples = new Map<string, ProviderSample[]>();
  private readonly windowMs: number;
  private readonly thresholdRate: number;
  private readonly minSamples: number;

  constructor(opts: { windowMs?: number; thresholdRate?: number; minSamples?: number } = {}) {
    this.windowMs = opts.windowMs ?? 5 * 60 * 1000;
    this.thresholdRate = opts.thresholdRate ?? 0.1;
    this.minSamples = opts.minSamples ?? 5;
  }

  record(provider: string, success: boolean, nowMs: number = Date.now()): void {
    const list = this.samples.get(provider) ?? [];
    list.push({ timestampMs: nowMs, success });
    const cutoff = nowMs - this.windowMs;
    this.samples.set(
      provider,
      list.filter((s) => s.timestampMs >= cutoff),
    );
  }

  selectProvider(primary: string, fallback: string, nowMs: number = Date.now()): FailoverDecision {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.samples.get(primary) ?? []).filter((s) => s.timestampMs >= cutoff);
    this.samples.set(primary, recent);

    if (recent.length < this.minSamples) {
      const failures = recent.filter((s) => !s.success).length;
      const rate = recent.length === 0 ? 0 : failures / recent.length;
      return { provider: primary, failedOver: false, failureRate: rate, alertEmitted: false };
    }

    const failures = recent.filter((s) => !s.success).length;
    const rate = failures / recent.length;

    if (rate > this.thresholdRate) {
      return {
        provider: fallback,
        failedOver: true,
        failureRate: rate,
        alertEmitted: true,
      };
    }

    return { provider: primary, failedOver: false, failureRate: rate, alertEmitted: false };
  }
}
