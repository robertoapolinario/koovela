import { describe, expect, it } from 'vitest';
import { ProviderFailoverMonitor } from './provider-failover.ts';
import { NotificationUsageTracker } from '../usage/usage.ts';
import { DestinationSuspensionStore } from './suspend.ts';

describe('delivery limits, failover and suspension (T047)', () => {
  it('fails over to alternative provider and emits alert when failure rate > 10% in 5 min (REQ-NOT-061)', () => {
    const monitor = new ProviderFailoverMonitor({ minSamples: 5 });
    const now = 1_700_000_000_000;

    for (let i = 0; i < 8; i += 1) monitor.record('twilio', true, now + i * 1000);
    for (let i = 0; i < 2; i += 1) monitor.record('twilio', false, now + 10_000 + i * 1000);

    const decision = monitor.selectProvider('twilio', 'zenvia', now + 15_000);
    expect(decision.failedOver).toBe(true);
    expect(decision.provider).toBe('zenvia');
    expect(decision.alertEmitted).toBe(true);
    expect(decision.failureRate).toBeCloseTo(0.2);
  });

  it('defers or falls back non-urgent SMS when daily_max is reached and emits 80% quota event (REQ-NOT-062/063)', () => {
    const tracker = new NotificationUsageTracker();
    tracker.setDailyMax('t1', '2026-12-14', 'sms', 5);

    const events: string[] = [];
    for (let i = 0; i < 4; i += 1) {
      const res = tracker.recordAttempt('t1', '2026-12-14', 'sms');
      expect(res.allowed).toBe(true);
      if (res.thresholdReachedEvent) events.push(res.thresholdReachedEvent.type);
    }
    expect(events).toEqual(['notification.quota.threshold_reached.v1']);

    // 5th succeeds
    expect(tracker.recordAttempt('t1', '2026-12-14', 'sms').allowed).toBe(true);

    // 6th non-urgent is deferred/fallback with alert
    const blocked = tracker.recordAttempt('t1', '2026-12-14', 'sms', { urgent: false });
    expect(blocked.allowed).toBe(false);
    expect(blocked.action).toBe('defer_or_fallback');
    expect(blocked.limitAlert).toBe(true);
  });

  it('suspends destination on bounce, spam or invalid_number with profile notice (REQ-NOT-065)', () => {
    const store = new DestinationSuspensionStore();
    store.register({
      destinationId: 'd1',
      consumerId: 'c1',
      channel: 'email',
      address: 'user@example.com',
    });

    const suspended = store.suspendByWebhook('d1', 'bounce');
    expect(suspended?.state).toBe('suspended');
    expect(suspended?.suspendReason).toBe('bounce');
    expect(suspended?.profileNotice).toContain('E-mail devolvido');
  });
});
