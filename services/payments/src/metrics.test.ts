import { metrics, type Meter, type MeterProvider, type MetricOptions } from '@opentelemetry/api';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * Confirma que `payments_confirm_duration_ms` declara `advice.explicitBucketBoundaries` com ao menos um
 * limite acima de 10 000 ms (SC-002), para que `PaymentsConfirmLatencyHigh` (`> 10000`) consiga disparar
 * em produção (spec 012, T061).
 */
describe('métricas de pagamentos (T061)', () => {
  afterEach(() => {
    metrics.disable();
    vi.resetModules();
  });

  it('declara explicitBucketBoundaries em payments_confirm_duration_ms com limites acima de 10000 ms', async () => {
    const histograms = new Map<string, MetricOptions | undefined>();
    const noopInstrument = { add: () => {}, record: () => {} };
    const meter: Meter = {
      createCounter: () => noopInstrument as never,
      createUpDownCounter: () => noopInstrument as never,
      createGauge: () => noopInstrument as never,
      createHistogram: (name, options) => {
        histograms.set(name, options);
        return noopInstrument as never;
      },
      createObservableCounter: () => ({ addCallback: () => {}, removeCallback: () => {} }),
      createObservableGauge: () => ({ addCallback: () => {}, removeCallback: () => {} }),
      createObservableUpDownCounter: () => ({ addCallback: () => {}, removeCallback: () => {} }),
      addBatchObservableCallback: () => {},
      removeBatchObservableCallback: () => {},
    };
    const provider: MeterProvider = { getMeter: () => meter };

    vi.resetModules();
    metrics.disable();
    metrics.setGlobalMeterProvider(provider);

    await import('./metrics.ts');

    const opts = histograms.get('payments_confirm_duration_ms');
    expect(opts).toBeDefined();
    expect(opts?.unit).toBe('ms');

    const boundaries = opts?.advice?.explicitBucketBoundaries;
    expect(boundaries).toBeDefined();
    expect(boundaries!.length).toBeGreaterThan(0);
    expect(boundaries).toContain(10000);
    expect(boundaries!.some((b) => b > 10000)).toBe(true);
    for (let i = 1; i < boundaries!.length; i += 1) {
      expect(boundaries![i]).toBeGreaterThan(boundaries![i - 1]!);
    }
  });
});
