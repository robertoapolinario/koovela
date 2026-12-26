import { createHmac, timingSafeEqual } from 'node:crypto';
import type { DeliveryRecorder } from './record.ts';

export function verifyWebhookSignature(payload: string, signature: string, secret: string): boolean {
  if (!signature || !secret) return false;
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ProviderWebhookEvent {
  provider: 'resend' | 'sms' | 'expo' | 'whatsapp';
  providerRef: string;
  status: 'delivered' | 'failed' | 'bounced' | 'invalid_token';
  token?: string;
  failureReason?: string;
}

export function handleProviderWebhook(recorder: DeliveryRecorder, event: ProviderWebhookEvent): void {
  if (event.status === 'invalid_token') {
    if (event.token) {
      recorder.suspendPushToken(event.token, 'invalid_token');
    }
    return;
  }
  recorder.record({
    id: `dlv-${event.providerRef}`,
    messageId: event.providerRef,
    channel: event.provider === 'resend' ? 'email' : event.provider === 'expo' ? 'push' : event.provider,
    provider: event.provider,
    providerRef: event.providerRef,
    state: event.status,
    ...(event.failureReason ? { failureReason: event.failureReason } : {}),
    costCents: 0n,
  });
}
