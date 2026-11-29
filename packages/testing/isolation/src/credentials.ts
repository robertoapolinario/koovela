import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { exportJWK, SignJWT, type JWK } from 'jose';
import { AUDIENCE, ISSUER, type ActorKind } from '@koovela/platform-authz';

/**
 * Credenciais reais para a suíte de isolamento (spec 003, T062; REQ-IDN-042): access tokens Ed25519
 * no mesmo formato dos emitidos pelo `identity` (iss, aud, sub, sid, kind, tid, auth_time), com um
 * JWKS próprio que o gateway de teste usa para validar. Assim os casos passam pelo authn, pela
 * resolução de tenant e pela autorização de verdade.
 */
export interface IssuedCredential {
  readonly token: string;
  readonly subject_id: string;
  readonly session_id: string;
  readonly tenant_id?: string | undefined;
  readonly kind: ActorKind;
}

export interface CredentialIssuer {
  /** JWKS público para o gateway de teste. */
  jwks(): Promise<{ keys: JWK[] }>;
  issue(input: { readonly kind: ActorKind; readonly subject_id: string; readonly tenant_id?: string; readonly support_session_id?: string; readonly authTime?: Date }): Promise<IssuedCredential>;
}

export function credentialIssuer(kid = 'isolation'): CredentialIssuer {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    async jwks() {
      return { keys: [{ ...(await exportJWK(publicKey)), kid, alg: 'EdDSA', use: 'sig' }] };
    },
    async issue(input) {
      const session_id = randomUUID();
      const now = input.authTime ?? new Date();
      const token = await new SignJWT({
        sid: session_id,
        kind: input.kind,
        auth_time: Math.floor(now.getTime() / 1000),
        ...(input.tenant_id ? { tid: input.tenant_id } : {}),
        ...(input.support_session_id ? { ss_id: input.support_session_id } : {}),
      })
        .setProtectedHeader({ alg: 'EdDSA', kid })
        .setSubject(input.subject_id)
        .setIssuer(ISSUER)
        .setAudience(AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(privateKey);
      return { token, subject_id: input.subject_id, session_id, tenant_id: input.tenant_id, kind: input.kind };
    },
  };
}
