import { fakeEmail, mailpitEmail, resendEmail, type EmailSender } from '@koovela/platform-email';
import { ExpoPushProvider, FakePushProvider, FakeWebPushProvider, VapidWebPushProvider } from '@koovela/platform-push';
import { failoverSms, fakeSms, genericHttpSms, type FakeSmsSink, type SmsProvider } from '@koovela/platform-sms';
import type { Senders } from './senders.ts';

export interface SendersConfig {
  readonly KOOVELA_ENV: string;
  readonly EMAIL_PROVIDER: string;
  readonly RESEND_API_KEY?: string | undefined;
  readonly SMS_PRIMARY: string;
  readonly SMS_FALLBACK?: string | undefined;
  readonly SMS_HTTP_URL?: string | undefined;
  readonly SMS_HTTP_TOKEN?: string | undefined;
  readonly EXPO_ACCESS_TOKEN?: string | undefined;
  readonly VAPID_PUBLIC_KEY?: string | undefined;
  readonly VAPID_PRIVATE_KEY?: string | undefined;
}

const VAPID_SUBJECT = 'https://koovela.com';

/**
 * Provedores do ambiente (REQ-NOT-060). O falso só existe em local e teste: fora deles, canal sem provedor
 * real declarado fica indisponível e o aviso segue pelo próximo canal. Provedor real declarado sem a
 * credencial é erro de configuração e impede o envio. O SMS falso também vale no dev, desde que o texto fique
 * guardado (`smsSink`): é assim que a homologação lê o link de gestão. Em produção, nunca.
 */
export function sendersFrom(cfg: SendersConfig, smsSink?: FakeSmsSink): Senders {
  const fakes = cfg.KOOVELA_ENV === 'local' || cfg.KOOVELA_ENV === 'test';
  const push = cfg.EXPO_ACCESS_TOKEN ? new ExpoPushProvider(cfg.EXPO_ACCESS_TOKEN) : fakes ? new FakePushProvider() : undefined;
  const browser =
    cfg.VAPID_PUBLIC_KEY && cfg.VAPID_PRIVATE_KEY ? new VapidWebPushProvider(VAPID_SUBJECT, cfg.VAPID_PUBLIC_KEY, cfg.VAPID_PRIVATE_KEY) : fakes ? new FakeWebPushProvider() : undefined;
  return { push, browser, sms: smsFrom(cfg, fakes || (cfg.KOOVELA_ENV === 'dev' && smsSink !== undefined), smsSink), email: emailFrom(cfg, fakes) };
}

function emailFrom(cfg: SendersConfig, fakes: boolean): EmailSender | undefined {
  if (cfg.EMAIL_PROVIDER === 'resend') {
    if (!cfg.RESEND_API_KEY) throw new Error('EMAIL_PROVIDER=resend sem RESEND_API_KEY');
    return resendEmail({ apiKey: cfg.RESEND_API_KEY });
  }
  if (!fakes) return undefined;
  return cfg.EMAIL_PROVIDER === 'mailpit' ? mailpitEmail() : fakeEmail();
}

function smsFrom(cfg: SendersConfig, fakes: boolean, sink: FakeSmsSink | undefined): SmsProvider | undefined {
  const make = (name: string | undefined): SmsProvider | undefined => {
    if (name === 'generic-http') {
      if (!cfg.SMS_HTTP_URL || !cfg.SMS_HTTP_TOKEN) throw new Error('SMS generic-http sem SMS_HTTP_URL/SMS_HTTP_TOKEN');
      return genericHttpSms({ url: cfg.SMS_HTTP_URL, token: cfg.SMS_HTTP_TOKEN });
    }
    return name === 'fake' && fakes ? fakeSms(sink) : undefined;
  };
  const primary = make(cfg.SMS_PRIMARY);
  const fallback = make(cfg.SMS_FALLBACK);
  return primary ? failoverSms(primary, fallback) : fallback;
}
