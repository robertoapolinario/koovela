import type { Kysely } from 'kysely';
import type { EmailSender } from '@koovela/platform-email';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { EMAIL_EXCHANGE, EMAIL_SEND_EVENT, EMAIL_TO_AAD, EMAIL_TOKEN_AAD } from './stage2.ts';

/**
 * Envio do link de confirmação de e-mail no `workers` (spec 003, T035): fila `identity.email.send`
 * (com DLQ). O link abre a tela de confirmação da web do consumidor (W12) ou do painel (equipe).
 */
export const emailSendTopology: Topology = { exchange: EMAIL_EXCHANGE, queue: 'identity.email.send', bindings: [EMAIL_SEND_EVENT], dlq: 'identity.email.send.dlq' };

export interface EmailWorkerDeps {
  readonly crypto: (db: Kysely<IdentityDb>) => Promise<IdentityCrypto>;
  readonly email: () => EmailSender;
  /** Bases das webs: `https://app.koovela.com` e `https://painel.koovela.com`. */
  readonly links: () => { readonly consumer: string; readonly staff: string };
}

export function confirmLink(base: string, token: string): string {
  return `${base.replace(/\/$/, '')}/confirmar-email?token=${encodeURIComponent(token)}`;
}

export function emailSendConsumer(deps: EmailWorkerDeps) {
  return {
    topology: emailSendTopology,
    async handle(db: Kysely<IdentityDb>, env: Envelope): Promise<string> {
      const d = env.data as { kind?: unknown; to_ciphertext?: unknown; token_ciphertext?: unknown };
      if ((d.kind !== 'consumer' && d.kind !== 'staff') || typeof d.to_ciphertext !== 'string' || typeof d.token_ciphertext !== 'string') return 'ignored';
      const crypto = await deps.crypto(db);
      const to = crypto.open(EMAIL_TO_AAD, d.to_ciphertext);
      const link = confirmLink(deps.links()[d.kind], crypto.open(EMAIL_TOKEN_AAD, d.token_ciphertext));
      await deps.email().send({
        to,
        subject: 'Confirme seu e-mail na Koovela',
        text: `Olá! Para confirmar este e-mail na Koovela, abra o link abaixo (vale por 24 horas e uma única vez):\n\n${link}\n\nSe não foi você, ignore esta mensagem.`,
        ref: env.event_id,
      });
      return 'sent';
    },
  };
}
