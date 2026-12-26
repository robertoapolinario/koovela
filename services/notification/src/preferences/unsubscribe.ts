import { createHmac, timingSafeEqual } from 'node:crypto';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { NotificationGroup } from '../../seeds/catalog.ts';

export type UnsubscribeChannel = 'email' | 'sms';
export interface UnsubscribeTarget {
  readonly consumerId: string;
  readonly group: NotificationGroup;
  readonly channel: UnsubscribeChannel;
}

const LINK = /^([A-Za-z0-9_-]{22})\.([a-z_]{1,20})\.(email|sms)\.([A-Za-z0-9_-]{22})$/;
const linkSignature = (payload: string, secret: string): Buffer => createHmac('sha256', secret).update(payload).digest().subarray(0, 16);

/**
 * Link de descadastro do contrato (`/v1/unsubscribe/{signed}`; REQ-NOT-041): consumidor, grupo e canal
 * com HMAC de 128 bits. Fica abaixo dos 100 caracteres que o Fastify aceita num parâmetro de rota.
 */
export function signUnsubscribeLink(target: UnsubscribeTarget, secret: string): string {
  const payload = `${uuidToBin(target.consumerId).toString('base64url')}.${target.group}.${target.channel}`;
  return `${payload}.${linkSignature(payload, secret).toString('base64url')}`;
}

export function verifyUnsubscribeLink(signed: string, secret: string): UnsubscribeTarget | null {
  const m = LINK.exec(signed);
  if (!m) return null;
  const [, consumer, group, channel, signature] = m as unknown as [string, string, string, UnsubscribeChannel, string];
  if (!timingSafeEqual(Buffer.from(signature, 'base64url'), linkSignature(`${consumer}.${group}.${channel}`, secret))) return null;
  return { consumerId: binToUuid(Buffer.from(consumer, 'base64url')), group: group as NotificationGroup, channel };
}

/* Formato anterior ao contrato, mantido só pelos testes T038 e T039. */

export function signUnsubscribeToken(consumerId: string, group: string, secret: string): string {
  const payload = `${consumerId}:${group}`;
  const sig = createHmac('sha256', secret).update(payload).digest('hex');
  return Buffer.from(`${payload}:${sig}`).toString('base64url');
}

export function verifyUnsubscribeToken(token: string, secret: string): { consumerId: string; group: string } | null {
  try {
    const decoded = Buffer.from(token, 'base64url').toString('utf8');
    const parts = decoded.split(':');
    if (parts.length !== 3) return null;
    const [consumerId, group, sig] = parts as [string, string, string];
    const expected = createHmac('sha256', secret).update(`${consumerId}:${group}`).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return { consumerId, group };
  } catch {
    return null;
  }
}

/** Chave do descadastro derivada da chave de HMAC do e-mail: o link não reaproveita outro segredo como está. */
export const unsubscribeSecretFrom = (hmacKey: string): string =>
  createHmac('sha256', hmacKey).update('notification.unsubscribe.v1').digest('hex');
