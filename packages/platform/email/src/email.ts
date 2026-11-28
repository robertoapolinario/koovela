/**
 * E-mail transacional (spec 003, T017; research R4): `EmailSender` com adaptadores `resend`
 * (staging e produção), `mailpit` (dev, pela API HTTP de envio do Mailpit) e `fake` (CI). Remetente
 * `notificacoes@mail.koovela.com`. O conteúdo (que pode levar link de uso único) nunca vai para log.
 */
export const FROM = 'Koovela <notificacoes@mail.koovela.com>';

export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html?: string | undefined;
  /** Referência própria para correlacionar o envio, sem dado pessoal. */
  readonly ref: string;
}

export interface EmailSender {
  readonly name: string;
  send(msg: EmailMessage): Promise<{ readonly id: string }>;
}

export type EmailLog = (event: { readonly provider: string; readonly ref: string; readonly ok: boolean; readonly error?: string }) => void;

export function fakeEmail(): EmailSender & { readonly messages: EmailMessage[]; last(to: string): EmailMessage | undefined } {
  const messages: EmailMessage[] = [];
  return {
    name: 'fake',
    messages,
    last: (to) => messages.filter((m) => m.to === to).at(-1),
    async send(msg) {
      messages.push(msg);
      return { id: `fake-${messages.length}` };
    },
  };
}

function httpSender(name: string, url: string, headers: Record<string, string>, body: (m: EmailMessage) => unknown, f: typeof fetch, log?: EmailLog): EmailSender {
  return {
    name,
    async send(msg) {
      const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body(msg)) });
      if (!res.ok) {
        log?.({ provider: name, ref: msg.ref, ok: false, error: `http_${res.status}` });
        throw Object.assign(new Error(`${name} respondeu ${res.status}`), { code: 'email_provider_error' });
      }
      log?.({ provider: name, ref: msg.ref, ok: true });
      const data = (await res.json().catch(() => ({}))) as { id?: unknown; ID?: unknown };
      return { id: String(data.id ?? data.ID ?? msg.ref) };
    },
  };
}

export function resendEmail(opts: { readonly apiKey: string; readonly fetch?: typeof fetch; readonly log?: EmailLog }): EmailSender {
  return httpSender(
    'resend',
    'https://api.resend.com/emails',
    { authorization: `Bearer ${opts.apiKey}` },
    (m) => ({ from: FROM, to: [m.to], subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) }),
    opts.fetch ?? fetch,
    opts.log,
  );
}

/** Mailpit local: `POST /api/v1/send`. */
export function mailpitEmail(opts: { readonly baseUrl?: string; readonly fetch?: typeof fetch; readonly log?: EmailLog } = {}): EmailSender {
  return httpSender(
    'mailpit',
    `${opts.baseUrl ?? 'http://mailpit:8025'}/api/v1/send`,
    {},
    (m) => ({ From: { Email: 'notificacoes@mail.koovela.com', Name: 'Koovela' }, To: [{ Email: m.to }], Subject: m.subject, Text: m.text, ...(m.html ? { HTML: m.html } : {}) }),
    opts.fetch ?? fetch,
    opts.log,
  );
}
