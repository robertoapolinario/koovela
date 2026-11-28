import { setTimeout as sleep } from 'node:timers/promises';
import type { Kysely } from 'kysely';
import { normalizePhone } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { issueChallenge } from './challenge.ts';
import { checkAndRecord, LIMITS, type LimitDeps } from './rate-limit.ts';

/**
 * Pedido de código (spec 003, T026/T027/T030; research R2; REQ-IDN-011/012). O mesmo trabalho para
 * qualquer celular válido: não se consulta se a conta existe (isso só se decide na confirmação), o
 * desafio é criado e o envio vai para a fila. A resposta leva sempre o mesmo formato e sai depois de
 * um tempo mínimo fixo, para o tempo não revelar nada (SC-002).
 */
export interface RequestOtpDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly limits: LimitDeps;
  /** Duração mínima da resposta. */
  readonly minDurationMs?: number | undefined;
}

export interface RequestOtpInput {
  readonly phone: string;
  readonly name?: string | undefined;
  readonly turnstileToken?: string | undefined;
  /** IP completo do cliente (para limite); guardado truncado. */
  readonly ip: string;
}

export const DEFAULT_MIN_DURATION_MS = 400;

/** IPv4 → /24; IPv6 → /48 (data-model.md `otp_challenge.ip_trunc`). */
export function truncateIp(ip: string): string {
  if (ip.includes(':')) return `${ip.split(':').slice(0, 3).join(':')}::`;
  const parts = ip.split('.');
  return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.0` : 'unknown';
}

export async function requestOtp(deps: RequestOtpDeps, input: RequestOtpInput): Promise<{ challenge_id: string; resend_after_seconds: number }> {
  const started = performance.now();
  try {
    const phone = normalizePhone(input.phone);
    if (!phone) throw new AppError('identity.phone_invalid', 400);
    const digits = phone.slice(3);
    await checkAndRecord(deps.limits, { phoneKey: deps.crypto.hash('phone', phone).toString('hex'), prefix: digits.slice(0, 6), ip: input.ip, turnstileToken: input.turnstileToken });
    const name = input.name?.trim().slice(0, 120) || undefined;
    const c = await issueChallenge(deps, { phone, purpose: 'login', ipTrunc: truncateIp(input.ip), pendingName: name });
    return { challenge_id: c.challengeId, resend_after_seconds: LIMITS.gapMs / 1000 };
  } finally {
    // O temporizador pode disparar um pouco antes: completa até a duração mínima.
    const min = deps.minDurationMs ?? DEFAULT_MIN_DURATION_MS;
    for (let rest = min - (performance.now() - started); rest > 0; rest = min - (performance.now() - started)) await sleep(Math.max(1, Math.ceil(rest)));
  }
}
