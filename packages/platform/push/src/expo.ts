import { Expo, type ExpoPushMessage, type ExpoPushReceipt, type ExpoPushTicket } from 'expo-server-sdk';

export interface PushSendInput {
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
}

export interface PushSendResult {
  ticketId: string;
  status: 'ok' | 'error';
  errorCode?: 'DeviceNotRegistered' | 'MessageTooBig' | 'MessageRateExceeded' | 'InvalidCredentials' | 'Unknown';
}

export interface PushProvider {
  send(input: PushSendInput): Promise<PushSendResult>;
  getReceipts(ticketIds: string[]): Promise<Record<string, { status: 'ok' | 'error'; errorCode?: string }>>;
}

export class ExpoPushProvider implements PushProvider {
  private readonly expo: Expo;

  constructor(accessToken?: string) {
    this.expo = new Expo(accessToken ? { accessToken } : {});
  }

  async send(input: PushSendInput): Promise<PushSendResult> {
    if (!Expo.isExpoPushToken(input.token)) {
      return { ticketId: '', status: 'error', errorCode: 'DeviceNotRegistered' };
    }
    const message: ExpoPushMessage = {
      to: input.token,
      title: input.title,
      body: input.body,
      sound: 'default',
      ...(input.data ? { data: input.data } : {}),
    };
    const tickets: ExpoPushTicket[] = await this.expo.sendPushNotificationsAsync([message]);
    const ticket = tickets[0];
    if (!ticket) {
      return { ticketId: '', status: 'error', errorCode: 'Unknown' };
    }
    if (ticket.status === 'ok') {
      return { ticketId: ticket.id, status: 'ok' };
    }
    const detailsError = ticket.details?.error;
    return {
      ticketId: '',
      status: 'error',
      errorCode:
        detailsError === 'DeviceNotRegistered' ||
        detailsError === 'MessageTooBig' ||
        detailsError === 'MessageRateExceeded' ||
        detailsError === 'InvalidCredentials'
          ? detailsError
          : 'Unknown',
    };
  }

  async getReceipts(
    ticketIds: string[],
  ): Promise<Record<string, { status: 'ok' | 'error'; errorCode?: string }>> {
    const chunks = this.expo.chunkPushNotificationReceiptIds(ticketIds);
    const result: Record<string, { status: 'ok' | 'error'; errorCode?: string }> = {};
    for (const chunk of chunks) {
      const receipts: Record<string, ExpoPushReceipt> = await this.expo.getPushNotificationReceiptsAsync(chunk);
      for (const [id, receipt] of Object.entries(receipts)) {
        if (receipt.status === 'ok') {
          result[id] = { status: 'ok' };
        } else {
          result[id] = { status: 'error', errorCode: receipt.details?.error ?? 'Unknown' };
        }
      }
    }
    return result;
  }
}

export class FakePushProvider implements PushProvider {
  public readonly sent: PushSendInput[] = [];
  private readonly invalidTokens = new Set<string>();
  private readonly receipts = new Map<string, { status: 'ok' | 'error'; errorCode?: string }>();
  private seq = 0;

  markInvalid(token: string): void {
    this.invalidTokens.add(token);
  }

  async send(input: PushSendInput): Promise<PushSendResult> {
    this.sent.push(input);
    if (this.invalidTokens.has(input.token)) {
      return { ticketId: '', status: 'error', errorCode: 'DeviceNotRegistered' };
    }
    this.seq += 1;
    const ticketId = `fake-expo-${this.seq}`;
    this.receipts.set(ticketId, { status: 'ok' });
    return { ticketId, status: 'ok' };
  }

  async getReceipts(
    ticketIds: string[],
  ): Promise<Record<string, { status: 'ok' | 'error'; errorCode?: string }>> {
    const out: Record<string, { status: 'ok' | 'error'; errorCode?: string }> = {};
    for (const id of ticketIds) {
      out[id] = this.receipts.get(id) ?? { status: 'ok' };
    }
    return out;
  }
}
