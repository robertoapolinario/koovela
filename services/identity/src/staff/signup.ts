import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Kysely } from 'kysely';
import { normalizeEmail } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { requestNoticeIn } from '../consumer/email-worker.ts';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { publish } from '../events.ts';
import { checkAndRecord, type LimitDeps } from '../otp/rate-limit.ts';
import { CHALLENGE_TTL_MS } from './auth.ts';
import { assertStrongPassword, hashSecret, type BreachCheck } from './password.ts';

/**
 * Cadastro de conta de equipe pela própria pessoa (spec 003, correção de 2026-11-29, T098;
 * REQ-IDN-082; data-model.md `staff_signup.*`):
 *   - o pedido guarda nome, e-mail e senha (argon2id) e manda o link de confirmação; a resposta é a
 *     mesma, no mesmo tempo mínimo, para e-mail com e sem conta (quem já tem conta recebe um aviso
 *     para entrar, sem link de cadastro);
 *   - limites e anti-robô do pedido de OTP (REQ-IDN-011), com o HMAC do e-mail no lugar do celular;
 *   - o link vale 7 dias, como o convite (REQ-IDN-024), e é de uso único; pedido novo do mesmo
 *     e-mail substitui o pendente;
 *   - a confirmação cria `person` e `staff_account` e devolve o desafio de cadastro do segundo fator
 *     (REQ-IDN-021); a conta entra sem tenant e só alcança o onboarding (REQ-IDN-083).
 */
export const SIGNUP_TTL_MS = 7 * 24 * 3_600_000;
const DEFAULT_MIN_DURATION_MS = 600;

export interface SignupDeps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
  readonly limits: LimitDeps;
  readonly breached: BreachCheck;
  readonly minDurationMs?: number | undefined;
  readonly now?: () => Date;
}

const tokenHash = (t: string) => createHash('sha256').update(t).digest();

export async function requestStaffSignup(
  deps: SignupDeps,
  input: { readonly email: string; readonly displayName: string; readonly password: string; readonly ip: string; readonly turnstileToken?: string | undefined },
): Promise<void> {
  const started = performance.now();
  try {
    const email = normalizeEmail(input.email);
    const name = input.displayName.trim().slice(0, 120);
    if (!email) throw new AppError('identity.email_invalid', 422);
    if (!name) throw new AppError('platform.validation', 400);
    const h = deps.crypto.hash('email', email);
    // Mesmos limites do OTP: a chave "phone" é o HMAC do e-mail; o prefixo agrupa por domínio.
    await checkAndRecord(deps.limits, { phoneKey: `email:${h.toString('hex')}`, prefix: `email:${email.split('@')[1] ?? ''}`, ip: input.ip, turnstileToken: input.turnstileToken });
    await assertStrongPassword(input.password, deps.breached);
    const now = deps.now?.() ?? new Date();
    const existing = await deps.db.selectFrom('identity_staff_account').select('account_id').where('email_hmac', '=', h).executeTakeFirst();
    const passwordHash = existing ? null : await hashSecret(input.password);
    await deps.db.transaction().execute(async (trx) => {
      if (existing) {
        await requestNoticeIn(trx, deps.crypto, { template: 'staff_signup_existing', to: email });
        return;
      }
      await trx.updateTable('identity_staff_signup').set({ state: 'expired' }).where('email_hmac', '=', h).where('state', '=', 'pending').execute();
      const token = randomBytes(32).toString('base64url');
      await trx
        .insertInto('identity_staff_signup')
        .values({
          signup_id: uuidToBin(newId()),
          email: deps.crypto.seal('identity_staff_signup.email', email),
          email_hmac: h,
          display_name: deps.crypto.seal('identity_staff_signup.display_name', name),
          password_hash: passwordHash as string,
          token_hash: tokenHash(token),
          expires_at: new Date(now.getTime() + SIGNUP_TTL_MS),
          state: 'pending',
          confirmed_at: null,
        })
        .execute();
      await requestNoticeIn(trx, deps.crypto, { template: 'staff_signup', to: email, token });
    });
  } finally {
    const min = deps.minDurationMs ?? DEFAULT_MIN_DURATION_MS;
    for (let rest = min - (performance.now() - started); rest > 0; rest = min - (performance.now() - started)) await sleep(Math.max(1, Math.ceil(rest)));
  }
}

const invalid = () => new AppError('identity.signup_invalid', 400);

export async function confirmStaffSignup(
  deps: Pick<SignupDeps, 'db' | 'crypto' | 'now'>,
  input: { readonly token: string; readonly surface?: 'tenant_web' | 'pro_app' | undefined },
): Promise<{ mfa_challenge_id: string }> {
  const now = deps.now?.() ?? new Date();
  return deps.db.transaction().execute(async (trx) => {
    const s = await trx.selectFrom('identity_staff_signup').selectAll().where('token_hash', '=', tokenHash(input.token)).forUpdate().executeTakeFirst();
    if (!s || s.state !== 'pending' || s.expires_at.getTime() <= now.getTime()) throw invalid();
    // Outra conta com o mesmo e-mail nasceu depois do pedido (convite aceito): o link não vale mais.
    const taken = await trx.selectFrom('identity_staff_account').select('account_id').where('email_hmac', '=', s.email_hmac).forUpdate().executeTakeFirst();
    if (taken) {
      await trx.updateTable('identity_staff_signup').set({ state: 'expired' }).where('signup_id', '=', s.signup_id).execute();
      throw invalid();
    }
    const email = deps.crypto.open('identity_staff_signup.email', s.email);
    const name = deps.crypto.open('identity_staff_signup.display_name', s.display_name);
    const person = newId();
    const account = newId();
    await trx.insertInto('identity_person').values({ person_id: uuidToBin(person), display_name: deps.crypto.seal('identity_person.display_name', name) }).execute();
    await trx
      .insertInto('identity_staff_account')
      .values({
        account_id: uuidToBin(account),
        person_id: uuidToBin(person),
        email: deps.crypto.seal('identity_staff_account.email', email),
        email_hmac: s.email_hmac,
        email_verified_at: now,
        password_hash: s.password_hash,
        mfa_totp_secret: null,
        mfa_totp_last_step: null,
        mfa_enrolled_at: null,
        locked_until: null,
        state: 'active',
        kind: 'tenant_staff',
      })
      .execute();
    const challenge = newId();
    await trx
      .insertInto('identity_mfa_challenge')
      .values({ challenge_id: uuidToBin(challenge), account_id: uuidToBin(account), purpose: 'enroll', surface: input.surface ?? 'tenant_web', session_id: null, webauthn_challenge: null, pending_totp_secret: null, expires_at: new Date(now.getTime() + CHALLENGE_TTL_MS * 6), used_at: null })
      .execute();
    await trx.updateTable('identity_staff_signup').set({ state: 'confirmed', confirmed_at: now }).where('signup_id', '=', s.signup_id).execute();
    await publish(trx, 'identity.staff.signed_up.v1', { account_id: account, person_id: person }, { correlationId: newId(), tenantId: null });
    return { mfa_challenge_id: challenge };
  });
}

export const signupIdOf = (b: Buffer) => binToUuid(b);
