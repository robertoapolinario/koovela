export interface WhatsAppSendInput {
  to: string;
  templateName: string;
  languageCode: string;
  bodyParams: string[];
  /** Only approved utility templates are allowed (REQ-NOT-005). */
  category: 'utility';
}

export interface WhatsAppSendResult {
  messageId: string;
  status: 'accepted' | 'rejected';
  reason?: string;
}

export interface WhatsAppProvider {
  sendTemplate(input: WhatsAppSendInput): Promise<WhatsAppSendResult>;
}

export class CloudApiWhatsAppProvider implements WhatsAppProvider {
  private readonly phoneNumberId: string;
  private readonly accessToken: string;
  private readonly enabled: boolean;

  constructor(phoneNumberId: string, accessToken: string, enabled: boolean) {
    this.phoneNumberId = phoneNumberId;
    this.accessToken = accessToken;
    this.enabled = enabled;
  }

  async sendTemplate(input: WhatsAppSendInput): Promise<WhatsAppSendResult> {
    if (!this.enabled) {
      return { messageId: '', status: 'rejected', reason: 'whatsapp_flag_disabled' };
    }
    if (input.category !== 'utility') {
      return { messageId: '', status: 'rejected', reason: 'only_utility_templates_allowed' };
    }
    const res = await fetch(`https://graph.facebook.com/v21.0/${this.phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: input.to,
        type: 'template',
        template: {
          name: input.templateName,
          language: { code: input.languageCode },
          components: [
            {
              type: 'body',
              parameters: input.bodyParams.map((text) => ({ type: 'text', text })),
            },
          ],
        },
      }),
    });
    if (!res.ok) {
      return { messageId: '', status: 'rejected', reason: `http_${res.status}` };
    }
    const data = (await res.json()) as { messages?: Array<{ id: string }> };
    const messageId = data.messages?.[0]?.id ?? '';
    return { messageId, status: 'accepted' };
  }
}

export class FakeWhatsAppProvider implements WhatsAppProvider {
  public readonly sent: WhatsAppSendInput[] = [];
  private seq = 0;
  private readonly enabled: boolean;

  constructor(enabled = true) {
    this.enabled = enabled;
  }

  async sendTemplate(input: WhatsAppSendInput): Promise<WhatsAppSendResult> {
    if (!this.enabled) {
      return { messageId: '', status: 'rejected', reason: 'whatsapp_flag_disabled' };
    }
    if (input.category !== 'utility') {
      return { messageId: '', status: 'rejected', reason: 'only_utility_templates_allowed' };
    }
    this.sent.push(input);
    this.seq += 1;
    return { messageId: `fake-wa-${this.seq}`, status: 'accepted' };
  }
}
