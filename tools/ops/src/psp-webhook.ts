#!/usr/bin/env node
import { createHmac, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';

/**
 * Aviso assinado do provedor de pagamento simulado (DF D63), para homologar a 012 pela tela: aprova um
 * recebedor em análise ou um Pix pendente pelo mesmo caminho do provedor real (assinatura, deduplicação
 * e troca de estado). Só local e dev; produção não tem provedor simulado e é recusada aqui também.
 */
export const PSP_EVENTS = { 'payee.active': 'pspRecipientRef', 'payee.rejected': 'pspRecipientRef', 'payment.approved': 'pspPaymentRef' } as const;
export type PspEvent = keyof typeof PSP_EVENTS;

const API: Readonly<Record<string, string>> = { local: 'http://api.koovela.localhost', dev: 'https://api-dev.koovela.com' };

export interface PspWebhook {
  readonly path: string;
  readonly rawBody: string;
  readonly headers: { readonly 'x-psp-signature': string };
}

export function buildPspWebhook(input: {
  readonly type: PspEvent;
  readonly tenantId: string;
  readonly payload: Readonly<Record<string, string>>;
  readonly secret: string;
  readonly now: Date;
}): PspWebhook {
  const rawBody = JSON.stringify({ id: `evt_ops_${randomUUID()}`, type: input.type, occurredAt: input.now.toISOString(), payload: { tenantId: input.tenantId, ...input.payload } });
  return { path: '/v1/webhooks/psp/fake', rawBody, headers: { 'x-psp-signature': createHmac('sha256', input.secret).update(rawBody).digest('hex') } };
}

const HELP = `uso: SMOKE_PSP_WEBHOOK_SECRET=… pnpm ops:psp-webhook --env local|dev --event <evento> --tenant <id> --ref <referência>

  --event   payee.active | payee.rejected (recebedor) ou payment.approved (Pix)
  --tenant  id do cliente (tenant)
  --ref     referência no provedor: psp_recipient_ref do recebedor ou psp_payment_ref do pagamento

O segredo é o psp_webhook_secret do ambiente e só é aceito por variável, para não ficar no histórico.`;

export async function runPspWebhook(args: readonly string[], env: NodeJS.ProcessEnv, fetchFn: typeof fetch = fetch): Promise<{ readonly code: number; readonly message: string }> {
  const arg = (flag: string) => {
    const i = args.indexOf(flag);
    return i === -1 ? undefined : args[i + 1];
  };
  const api = API[arg('--env') ?? ''];
  if (!api) return { code: 2, message: `✖ --env deve ser local ou dev\n\n${HELP}` };
  const event = arg('--event') ?? '';
  const tenantId = arg('--tenant');
  const ref = arg('--ref');
  if (!Object.hasOwn(PSP_EVENTS, event) || !tenantId || !ref) return { code: 2, message: HELP };
  const secret = env.SMOKE_PSP_WEBHOOK_SECRET;
  if (!secret) return { code: 2, message: `✖ SMOKE_PSP_WEBHOOK_SECRET ausente\n\n${HELP}` };
  const type = event as PspEvent;
  const hook = buildPspWebhook({ type, tenantId, payload: { [PSP_EVENTS[type]]: ref }, secret, now: new Date() });
  const res = await fetchFn(`${api}${hook.path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...hook.headers }, body: hook.rawBody });
  return res.ok ? { code: 0, message: `✔ ${type} aceito (HTTP ${res.status})` } : { code: 1, message: `✖ ${type} recusado (HTTP ${res.status})` };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const r = await runPspWebhook(process.argv.slice(2), process.env);
  (r.code === 0 ? console.log : console.error)(r.message);
  process.exitCode = r.code;
}
