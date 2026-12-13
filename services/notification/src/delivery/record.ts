export type DeliveryState = 'queued' | 'sent' | 'delivered' | 'failed' | 'bounced';

export interface DeliveryRecord {
  id: string;
  messageId: string;
  channel: string;
  provider: string;
  providerRef?: string;
  state: DeliveryState;
  failureReason?: string;
  costCents: bigint;
}

export class DeliveryRecorder {
  public readonly records: DeliveryRecord[] = [];
  public readonly suspendedTokens = new Set<string>();

  record(entry: DeliveryRecord): void {
    this.records.push(entry);
  }

  suspendPushToken(token: string, reason: 'invalid_token'): void {
    void reason;
    this.suspendedTokens.add(token);
  }

  isTokenSuspended(token: string): boolean {
    return this.suspendedTokens.has(token);
  }
}
