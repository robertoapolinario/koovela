import webpush from 'web-push';

export interface WebPushSubscription {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface WebPushSendInput {
  subscription: WebPushSubscription;
  title: string;
  body: string;
  url?: string;
}

export interface WebPushSendResult {
  status: 'ok' | 'error';
  invalidSubscription?: boolean;
}

export interface WebPushProvider {
  send(input: WebPushSendInput): Promise<WebPushSendResult>;
}

export class VapidWebPushProvider implements WebPushProvider {
  constructor(subject: string, publicKey: string, privateKey: string) {
    webpush.setVapidDetails(subject, publicKey, privateKey);
  }

  async send(input: WebPushSendInput): Promise<WebPushSendResult> {
    try {
      await webpush.sendNotification(
        input.subscription,
        JSON.stringify({ title: input.title, body: input.body, url: input.url }),
      );
      return { status: 'ok' };
    } catch (err: unknown) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      if (statusCode === 404 || statusCode === 410) {
        return { status: 'error', invalidSubscription: true };
      }
      return { status: 'error' };
    }
  }
}

export class FakeWebPushProvider implements WebPushProvider {
  public readonly sent: WebPushSendInput[] = [];
  private readonly invalidEndpoints = new Set<string>();

  markInvalid(endpoint: string): void {
    this.invalidEndpoints.add(endpoint);
  }

  async send(input: WebPushSendInput): Promise<WebPushSendResult> {
    this.sent.push(input);
    if (this.invalidEndpoints.has(input.subscription.endpoint)) {
      return { status: 'error', invalidSubscription: true };
    }
    return { status: 'ok' };
  }
}
