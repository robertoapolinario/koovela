import { describe, expect, it, vi } from 'vitest';
import { fakeEmail, FROM, mailpitEmail, resendEmail, type EmailMessage } from './email.ts';

// T011 — fake grava; adaptadores HTTP; nenhum conteúdo nos logs.
const msg: EmailMessage = { to: 'dona@sintetico.test', subject: 'Confirme seu e-mail', text: 'Abra https://painel.koovela.com/confirmar?t=SEGREDO', ref: 'r-1' };

describe('e-mail', () => {
  it('fake grava a mensagem para leitura', async () => {
    const e = fakeEmail();
    await e.send(msg);
    expect(e.last('dona@sintetico.test')).toEqual(msg);
  });

  it('resend: remetente notificacoes@mail.koovela.com e credencial', async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ id: 're_1' }), { status: 200 }));
    expect(await resendEmail({ apiKey: 'k', fetch: f as unknown as typeof fetch }).send(msg)).toEqual({ id: 're_1' });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.resend.com/emails');
    expect(JSON.parse(init.body as string)).toMatchObject({ from: FROM, to: ['dona@sintetico.test'] });
  });

  it('mailpit pela API de envio; falha vira email_provider_error sem conteúdo no log', async () => {
    const log = vi.fn();
    const ok = vi.fn(async () => new Response(JSON.stringify({ ID: 'm1' }), { status: 200 }));
    expect(await mailpitEmail({ fetch: ok as unknown as typeof fetch, log }).send(msg)).toEqual({ id: 'm1' });
    expect((ok.mock.calls[0] as unknown as [string])[0]).toBe('http://mailpit:8025/api/v1/send');
    const bad = vi.fn(async () => new Response('x', { status: 500 }));
    await expect(mailpitEmail({ fetch: bad as unknown as typeof fetch, log }).send(msg)).rejects.toMatchObject({ code: 'email_provider_error' });
    const logged = JSON.stringify(log.mock.calls);
    expect(logged).not.toContain('SEGREDO');
    expect(logged).not.toContain('dona@');
  });
});
