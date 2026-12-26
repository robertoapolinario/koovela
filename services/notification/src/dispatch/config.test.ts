import { describe, expect, it } from 'vitest';
import { sendersFrom, type SendersConfig } from './config.ts';

const base: SendersConfig = { KOOVELA_ENV: 'dev', EMAIL_PROVIDER: 'fake', SMS_PRIMARY: 'fake' };

describe('provedores por configuração (REQ-NOT-060)', () => {
  it.each(['dev', 'production'])('em %s, canal sem provedor real fica indisponível', (KOOVELA_ENV) => {
    expect(sendersFrom({ ...base, KOOVELA_ENV, SMS_FALLBACK: 'fake' })).toEqual({ push: undefined, browser: undefined, sms: undefined, email: undefined });
    expect(sendersFrom({ ...base, KOOVELA_ENV, EMAIL_PROVIDER: 'mailpit' }).email).toBeUndefined();
  });

  it.each(['local', 'test'])('em %s, os provedores falsos valem', (KOOVELA_ENV) => {
    const s = sendersFrom({ ...base, KOOVELA_ENV });
    expect([s.push, s.browser, s.sms, s.email].every(Boolean)).toBe(true);
    expect(s.email?.name).toBe('fake');
    expect(sendersFrom({ ...base, KOOVELA_ENV, EMAIL_PROVIDER: 'mailpit' }).email?.name).toBe('mailpit');
  });

  it('usa o provedor real declarado', () => {
    const s = sendersFrom({ ...base, EMAIL_PROVIDER: 'resend', RESEND_API_KEY: 'k', SMS_PRIMARY: 'generic-http', SMS_HTTP_URL: 'https://sms.example.test', SMS_HTTP_TOKEN: 't', EXPO_ACCESS_TOKEN: 'e' });
    expect(s.email?.name).toBe('resend');
    expect(s.sms?.name).toContain('generic-http');
    expect(s.push).toBeDefined();
  });

  it('provedor real sem credencial é erro, não silêncio', () => {
    expect(() => sendersFrom({ ...base, EMAIL_PROVIDER: 'resend' })).toThrow(/RESEND_API_KEY/);
    expect(() => sendersFrom({ ...base, SMS_PRIMARY: 'generic-http' })).toThrow(/SMS_HTTP/);
  });
});
