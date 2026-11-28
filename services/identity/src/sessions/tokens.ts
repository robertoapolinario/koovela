import { createHash, createPrivateKey, createPublicKey, randomBytes, type KeyObject } from 'node:crypto';
import { exportJWK, SignJWT, type JWK, type JWTPayload } from 'jose';
import { AUDIENCE, ISSUER, type AccessClaims } from '@koovela/platform-authz';

/**
 * Credenciais (spec 003, T014; research R5; REQ-IDN-030):
 *   - access token: JWT assinado com Ed25519 (`EdDSA`), `kid` rotativo, validade de 15 min, com
 *     `sub`, `sid`, `kind`, `tid` (tenant ativo: equipe e suporte), `ss_id` (sessão de suporte) e
 *     `auth_time`. Sem papéis: a autorização vem do cache por versão, nunca do token;
 *   - refresh token: opaco, 256 bits, guardado só como SHA-256.
 */
export const ACCESS_TTL_SECONDS = 15 * 60;

// Verificação e claims ficam em @koovela/platform-authz: o gateway valida sem depender do domínio.
export { AUDIENCE, ISSUER, verifyAccess, type AccessClaims, type KeyResolver } from '@koovela/platform-authz';

export interface SigningKey {
  readonly kid: string;
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
}

/** A chave da configuração: `JWT_SIGNING_KEY_REF` (PKCS8 PEM em base64) e `JWT_KID`. */
export function signingKeyFrom(pemBase64: string, kid: string): SigningKey {
  const privateKey = createPrivateKey(Buffer.from(pemBase64, 'base64').toString('utf8'));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('a chave de assinatura dos JWT tem de ser Ed25519');
  return { kid, privateKey, publicKey: createPublicKey(privateKey) };
}

export async function signAccess(key: SigningKey, claims: AccessClaims, opts: { readonly now?: Date; readonly ttlSeconds?: number } = {}): Promise<string> {
  const iat = Math.floor((opts.now ?? new Date()).getTime() / 1000);
  const payload: JWTPayload = { sid: claims.sid, kind: claims.kind, auth_time: claims.auth_time, ...(claims.tid ? { tid: claims.tid } : {}), ...(claims.ss_id ? { ss_id: claims.ss_id } : {}) };
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'EdDSA', kid: key.kid, typ: 'JWT' })
    .setSubject(claims.sub)
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt(iat)
    .setExpirationTime(iat + (opts.ttlSeconds ?? ACCESS_TTL_SECONDS))
    .sign(key.privateKey);
}

/** JWKS publicado internamente para o gateway: a chave atual e as anteriores ainda válidas. */
export async function jwksOf(keys: readonly SigningKey[]): Promise<{ keys: JWK[] }> {
  return { keys: await Promise.all(keys.map(async (k) => ({ ...(await exportJWK(k.publicKey)), kid: k.kid, alg: 'EdDSA', use: 'sig' }))) };
}

export const hashRefresh = (token: string): Buffer => createHash('sha256').update(token, 'utf8').digest();

export function newRefreshToken(): { readonly token: string; readonly hash: Buffer } {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashRefresh(token) };
}
