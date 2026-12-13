import { describe, expect, it } from 'vitest';
import { selectChannels, DEFAULT_CHANNEL_ORDER, TRANSACTIONAL_EMAIL_FROM } from './select.js';

describe('Channel policy selection (T007)', () => {
  it('follows default order: push (if app) -> sms -> verified email -> whatsapp, always with inbox (REQ-NOT-003)', () => {
    expect(DEFAULT_CHANNEL_ORDER).toEqual(['push', 'sms', 'email', 'whatsapp']);

    const withApp = selectChannels({
      group: 'essential',
      hasApp: true,
      destinations: {
        pushTokens: ['ExponentPushToken[abc]'],
        sms: '+5511999999999',
        email: 'a@b.com',
        emailVerified: true,
        whatsapp: '+5511999999999',
      },
      whatsappEnabled: true,
    });
    expect(withApp.primary).toBe('push');
    expect(withApp.fallback).toBe('sms');
    expect(withApp.inbox).toBe(true);
  });

  it('never allows scheduling notifications to depend only on push', () => {
    const result = selectChannels({
      group: 'essential',
      isScheduling: true,
      hasApp: true,
      destinations: {
        pushTokens: ['ExponentPushToken[abc]'],
        sms: '+5511999999999',
      },
      whatsappEnabled: false,
    });
    expect(result.primary).toBe('push');
    expect(result.fallback).toBe('sms');
    expect(result.inbox).toBe(true);
  });

  it('never uses WhatsApp for promotional group (REQ-NOT-005)', () => {
    const result = selectChannels({
      group: 'promotional',
      hasApp: false,
      destinations: {
        whatsapp: '+5511999999999',
      },
      whatsappEnabled: true,
    });
    expect(result.primary).toBeNull();
    expect(result.allowedChannels).not.toContain('whatsapp');
  });

  it('uses transactional sender domain notificacoes@mail.koovela.com and never news.koovela.com (REQ-NOT-004)', () => {
    expect(TRANSACTIONAL_EMAIL_FROM).toBe('notificacoes@mail.koovela.com');
    expect(TRANSACTIONAL_EMAIL_FROM).not.toContain('news.koovela.com');
  });
});
