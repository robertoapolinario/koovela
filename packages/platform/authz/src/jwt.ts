import type { KeyObject } from 'node:crypto';
import { jwtVerify, type JWK } from 'jose';

/**
 * Verificação do access token (spec 003, research R5/R6): usada pelo `gateway` (plugin `authn`) e
 * pelo `identity`. JWT Ed25519 (`EdDSA`) do emissor `koovela-identity`, com `sub`, `sid`, `kind`,
 * `tid` (tenant ativo, equipe e suporte), `ss_id` (sessão de suporte) e `auth_time`.
 */
export const ISSUER = 'koovela-identity';
export const AUDIENCE = 'koovela';

export type ActorKind = 'consumer' | 'staff' | 'platform_admin' | 'support';

export interface AccessClaims {
  readonly sub: string;
  readonly sid: string;
  readonly kind: ActorKind;
  readonly tid?: string | undefined;
  readonly ss_id?: string | undefined;
  /** Instante da última autenticação (segundos); reautenticação ≤ 5 min (REQ-IDN-022). */
  readonly auth_time: number;
}

export type KeyResolver = (kid: string | undefined) => Promise<KeyObject | JWK | undefined>;

export async function verifyAccess(token: string, resolve: KeyResolver, now?: Date): Promise<AccessClaims & { readonly exp: number }> {
  const { payload } = await jwtVerify(token, async (header) => {
    const k = await resolve(header.kid);
    if (!k) throw Object.assign(new Error('kid desconhecido'), { code: 'ERR_JWKS_NO_MATCHING_KEY' });
    return k as KeyObject;
  }, { issuer: ISSUER, audience: AUDIENCE, algorithms: ['EdDSA'], ...(now ? { currentDate: now } : {}) });
  const kinds: readonly string[] = ['consumer', 'staff', 'platform_admin', 'support'];
  if (typeof payload.sub !== 'string' || typeof payload.sid !== 'string' || !kinds.includes(payload.kind as string) || typeof payload.auth_time !== 'number') {
    throw Object.assign(new Error('claims inválidas'), { code: 'ERR_JWT_CLAIM_VALIDATION_FAILED' });
  }
  return {
    sub: payload.sub,
    sid: payload.sid,
    kind: payload.kind as ActorKind,
    auth_time: payload.auth_time,
    exp: payload.exp as number,
    ...(typeof payload.tid === 'string' ? { tid: payload.tid } : {}),
    ...(typeof payload.ss_id === 'string' ? { ss_id: payload.ss_id } : {}),
  };
}

