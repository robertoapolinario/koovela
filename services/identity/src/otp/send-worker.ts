import type { Kysely } from 'kysely';
import type { Envelope, Topology } from '@koovela/platform-outbox';
import type { SmsProvider } from '@koovela/platform-sms';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { recordSmsSent } from '../metrics.ts';
import { OTP_CODE_AAD, OTP_EXCHANGE, OTP_PHONE_AAD, OTP_SEND_EVENT } from './challenge.ts';

/**
 * Envio do SMS do OTP no `workers` (spec 003, T028; research R2/R3): consome a fila
 * `identity.otp.send` (com DLQ), decifra celular e código e manda pelo `SmsProvider` (primário com
 * alternativo). A resposta HTTP do pedido já saiu, em tempo fixo, antes disto. Nada do conteúdo vai
 * para log.
 */
export const otpSendTopology: Topology = {
  exchange: OTP_EXCHANGE,
  queue: 'identity.otp.send',
  bindings: [OTP_SEND_EVENT],
  dlq: 'identity.otp.send.dlq',
};

export const smsBody = (code: string): string => `Koovela: seu código é ${code}. Vale por 5 minutos. Não compartilhe.`;

export interface SendDeps {
  readonly crypto: (db: Kysely<IdentityDb>) => Promise<IdentityCrypto>;
  readonly sms: () => SmsProvider;
}

export function otpSendConsumer(deps: SendDeps) {
  return {
    topology: otpSendTopology,
    async handle(db: Kysely<IdentityDb>, env: Envelope): Promise<string> {
      const d = env.data as { challenge_id?: unknown; phone_ciphertext?: unknown; code_ciphertext?: unknown };
      if (typeof d.challenge_id !== 'string' || typeof d.phone_ciphertext !== 'string' || typeof d.code_ciphertext !== 'string') return 'ignored';
      const crypto = await deps.crypto(db);
      const to = crypto.open(OTP_PHONE_AAD, d.phone_ciphertext);
      const code = crypto.open(OTP_CODE_AAD, d.code_ciphertext);
      const receipt = await deps.sms().send({ to, body: smsBody(code), ref: d.challenge_id });
      recordSmsSent(receipt.provider);
      return 'sent';
    },
  };
}
