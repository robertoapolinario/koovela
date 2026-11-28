import { describe, expect, it, vi } from 'vitest';
import { failoverSms, fakeSms, genericHttpSms, parseDeliveryStatus, type SmsMessage } from './sms.ts';

// T011 — fake grava para leitura; failover; nenhum conteúdo de mensagem nos logs.
const msg: SmsMessage = { to: '+5511900000001', body: 'Koovela: seu código é 482913', ref: '0190f0a1-2b3c-7d4e-8f50-6a7b8c9d0e1f' };
const broken = { name: 'quebrado', send: async () => Promise.reject(Object.assign(new Error('500'), { code: 'sms_provider_error' })) };

describe('SMS', () => {
  it('fake grava a mensagem para leitura (e no sink do ambiente local)', async () => {
    const sink = { record: vi.fn(async () => undefined) };
    const sms = fakeSms(sink);
    await sms.send(msg);
    expect(sms.last('+5511900000001')).toEqual(msg);
    expect(sink.record).toHaveBeenCalledWith(msg);
  });

  it('failover: primário falha → alternativo; os dois falham → sms_unavailable', async () => {
    const alt = fakeSms();
    expect((await failoverSms(broken, alt).send(msg)).provider).toBe('fake');
    expect(alt.messages).toHaveLength(1);
    await expect(failoverSms(broken, broken).send(msg)).rejects.toMatchObject({ code: 'sms_unavailable' });
    await expect(failoverSms(broken, undefined).send(msg)).rejects.toMatchObject({ code: 'sms_unavailable' });
  });

  it('nenhum conteúdo de mensagem (nem celular) no log', async () => {
    const log = vi.fn();
    await failoverSms(broken, fakeSms(), log).send(msg);
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain('482913');
    expect(logged).not.toContain('900000001');
    expect(log.mock.calls.map((c) => c[0])).toEqual([
      { provider: 'quebrado', ref: msg.ref, ok: false, error: 'sms_provider_error' },
      { provider: 'fake', ref: msg.ref, ok: true },
    ]);
  });

  it('generic-http: POST com credencial; erro do provedor vira sms_provider_error', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ id: 'p-1' }), { status: 200 }));
    const r = await genericHttpSms({ url: 'https://sms.example/send', token: 't', fetch: f as unknown as typeof fetch }).send(msg);
    expect(r).toEqual({ provider: 'generic-http', providerMessageId: 'p-1' });
    expect(f).toHaveBeenCalledWith('https://sms.example/send', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ authorization: 'Bearer t' }) }));
    const bad = vi.fn(async () => new Response('x', { status: 503 }));
    await expect(genericHttpSms({ url: 'https://sms.example/send', token: 't', fetch: bad as unknown as typeof fetch }).send(msg)).rejects.toMatchObject({ code: 'sms_provider_error' });
  });

  it('webhook de status: entregue ou falhou; formato desconhecido é ignorado', () => {
    expect(parseDeliveryStatus({ ref: msg.ref, status: 'DELIVERED' })).toEqual({ ref: msg.ref, status: 'delivered' });
    expect(parseDeliveryStatus({ ref: msg.ref, status: 'undelivered' })).toEqual({ ref: msg.ref, status: 'failed' });
    expect(parseDeliveryStatus({ ref: 'x', status: 'failed' })).toBeUndefined();
    expect(parseDeliveryStatus({ ref: msg.ref, status: 'queued' })).toBeUndefined();
  });
});
