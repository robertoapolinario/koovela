import type { EmailSender } from '@koovela/platform-email';
import type { PushProvider, WebPushProvider } from '@koovela/platform-push';
import type { SmsProvider } from '@koovela/platform-sms';

/**
 * Provedores de envio do ambiente. Canal sem provedor real configurado fica fora: o aviso vai pelo próximo
 * canal da política, em vez de constar como enviado sem ter saído.
 */
export interface Senders {
  readonly push?: PushProvider | undefined;
  readonly browser?: WebPushProvider | undefined;
  readonly sms?: SmsProvider | undefined;
  readonly email?: EmailSender | undefined;
}
