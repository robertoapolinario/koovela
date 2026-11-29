/**
 * Envio de SMS do OTP (spec 003, T017; research R3): interface `SmsProvider` com adaptadores `fake`
 * (dev, CI e staging sintético: grava para leitura, custo zero) e `generic-http` (provedor real,
 * configurável), mais failover do primário para o alternativo e leitura do webhook de status.
 * O conteúdo da mensagem (que leva o código) nunca vai para log: só provedor, referência e resultado.
 */
export interface SmsMessage {
  /** E.164. */
  readonly to: string;
  readonly body: string;
  /** Referência própria (ex.: `challenge_id`), devolvida no webhook de status. */
  readonly ref: string;
}

export interface SmsReceipt {
  readonly provider: string;
  readonly providerMessageId: string;
}

export interface SmsProvider {
  readonly name: string;
  send(msg: SmsMessage): Promise<SmsReceipt>;
}

/** Log sem conteúdo: só metadados do envio. */
export type SmsLog = (event: { readonly provider: string; readonly ref: string; readonly ok: boolean; readonly error?: string }) => void;

/** Onde o `fake` guarda as mensagens (memória nos testes; Redis no ambiente local, para `pnpm koovela otp last`). */
export interface FakeSmsSink {
  record(msg: SmsMessage): Promise<void>;
}

export function fakeSms(sink?: FakeSmsSink): SmsProvider & { readonly messages: SmsMessage[]; last(to: string): SmsMessage | undefined } {
  const messages: SmsMessage[] = [];
  let n = 0;
  return {
    name: 'fake',
    messages,
    last: (to) => messages.filter((m) => m.to === to).at(-1),
    async send(msg) {
      messages.push(msg);
      await sink?.record(msg);
      return { provider: 'fake', providerMessageId: `fake-${++n}` };
    },
  };
}

/** Provedor HTTP genérico: `POST url` com `{ to, body, ref }` e `Authorization: Bearer token`. */
export function genericHttpSms(opts: { readonly url: string; readonly token: string; readonly name?: string; readonly fetch?: typeof fetch }): SmsProvider {
  const f = opts.fetch ?? fetch;
  const name = opts.name ?? 'generic-http';
  return {
    name,
    async send(msg) {
      const res = await f(opts.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token}` },
        body: JSON.stringify({ to: msg.to, body: msg.body, ref: msg.ref }),
      });
      if (!res.ok) throw Object.assign(new Error(`${name} respondeu ${res.status}`), { code: 'sms_provider_error' });
      const data = (await res.json().catch(() => ({}))) as { id?: unknown };
      return { provider: name, providerMessageId: typeof data.id === 'string' ? data.id : msg.ref };
    },
  };
}

/** Primário e, se ele falhar, o alternativo. Falhando os dois, `sms_unavailable`. */
export function failoverSms(primary: SmsProvider, fallback: SmsProvider | undefined, log?: SmsLog): SmsProvider {
  return {
    name: `${primary.name}+${fallback?.name ?? 'none'}`,
    async send(msg) {
      try {
        const r = await primary.send(msg);
        log?.({ provider: primary.name, ref: msg.ref, ok: true });
        return r;
      } catch (e) {
        log?.({ provider: primary.name, ref: msg.ref, ok: false, error: (e as { code?: string }).code ?? 'error' });
        if (!fallback) throw Object.assign(new Error('SMS indisponível'), { code: 'sms_unavailable' });
      }
      try {
        const r = await fallback.send(msg);
        log?.({ provider: fallback.name, ref: msg.ref, ok: true });
        return r;
      } catch (e) {
        log?.({ provider: fallback.name, ref: msg.ref, ok: false, error: (e as { code?: string }).code ?? 'error' });
        throw Object.assign(new Error('SMS indisponível'), { code: 'sms_unavailable' });
      }
    },
  };
}

/** Webhook de status do provedor: `{ ref, status }` (delivered | failed). Outro formato → `undefined`. */
export function parseDeliveryStatus(body: unknown): { readonly ref: string; readonly status: 'delivered' | 'failed' } | undefined {
  const b = body as { ref?: unknown; status?: unknown } | null;
  if (!b || typeof b.ref !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.ref)) return undefined;
  const s = String(b.status).toLowerCase();
  if (['delivered', 'sent_delivered', 'ok'].includes(s)) return { ref: b.ref, status: 'delivered' };
  if (['failed', 'undelivered', 'rejected', 'error'].includes(s)) return { ref: b.ref, status: 'failed' };
  return undefined;
}
