import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Link de descadastro das ofertas de horário vago (spec 014, D60; REQ-FIL-041): quem envia é a central de avisos
 * (011) e quem confere é a agenda, dona do consentimento. Leva só identificadores e a assinatura, sem dado pessoal,
 * e cabe nos 100 caracteres que o Fastify aceita num parâmetro de rota.
 */
export const OFFER_CHANNELS = ['push', 'sms', 'email'] as const;
export type OfferChannel = (typeof OFFER_CHANNELS)[number];

export interface OfferUnsubscribeTarget {
  readonly tenantId: string;
  readonly consumerId: string;
  readonly businessId: string;
  readonly channel: OfferChannel;
}

const PAYLOAD_BYTES = 49;
const MAC_BYTES = 16;
const uuidBytes = (id: string): Buffer => Buffer.from(id.replaceAll('-', ''), 'hex');
const uuidText = (b: Buffer): string => b.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
const mac = (payload: Buffer, secret: string): Buffer => createHmac('sha256', secret).update(payload).digest().subarray(0, MAC_BYTES);

/** Chave derivada da chave de HMAC do e-mail: o link não reaproveita outro segredo como está. */
export const offerUnsubscribeSecret = (hmacKey: string): string => createHmac('sha256', hmacKey).update('scheduling.offer_unsubscribe.v1').digest('hex');

export function signOfferUnsubscribe(target: OfferUnsubscribeTarget, secret: string): string {
  const payload = Buffer.concat([uuidBytes(target.tenantId), uuidBytes(target.consumerId), uuidBytes(target.businessId), Buffer.from([OFFER_CHANNELS.indexOf(target.channel)])]);
  return Buffer.concat([payload, mac(payload, secret)]).toString('base64url');
}

/** Nulo quando o link foi alterado ou não é nosso. */
export function verifyOfferUnsubscribe(signed: string, secret: string): OfferUnsubscribeTarget | null {
  const raw = Buffer.from(signed, 'base64url');
  // A volta ao texto recusa formas diferentes de escrever os mesmos bytes.
  if (raw.length !== PAYLOAD_BYTES + MAC_BYTES || raw.toString('base64url') !== signed) return null;
  const payload = raw.subarray(0, PAYLOAD_BYTES);
  if (!timingSafeEqual(raw.subarray(PAYLOAD_BYTES), mac(payload, secret))) return null;
  const channel = OFFER_CHANNELS[payload[48] ?? -1];
  if (!channel) return null;
  return { tenantId: uuidText(payload.subarray(0, 16)), consumerId: uuidText(payload.subarray(16, 32)), businessId: uuidText(payload.subarray(32, 48)), channel };
}
