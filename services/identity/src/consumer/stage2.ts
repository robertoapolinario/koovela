import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Kysely, Selectable, Transaction } from 'kysely';
import { normalizeCpf, normalizeEmail } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { createEnvelope, enqueue, newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { IdentityCrypto } from '../crypto.ts';
import type { IdentityDb } from '../db.ts';
import { DOMAIN } from '../domain.ts';
import { publish } from '../events.ts';

/**
 * Etapa 2 do consumidor (spec 003, T035; REQ-IDN-003/004/005/006/071; data-model.md `consumer.*`):
 *   - nome pode ser corrigido a qualquer momento;
 *   - CPF: dígito verificador e único por `cpf_hmac`; a recusa por duplicidade é a mesma mensagem de
 *     qualquer CPF recusado, sem revelar a outra conta; depois de gravado, só o suporte troca;
 *   - data de nascimento: 18 anos ou mais; depois de gravada, só o suporte troca;
 *   - e-mail: guardado sem confirmação; vale quando o link de uso único (24 h) é aberto;
 *   - `profile_stage = 2` quando CPF, nascimento e e-mail confirmado estão presentes
 *     (`identity.consumer.profile_completed.v1`).
 */
export const EMAIL_LINK_TTL_MS = 24 * 3_600_000;
export const EMAIL_EXCHANGE = 'identity.email';
export const EMAIL_SEND_EVENT = 'identity.email.verification_requested.v1';
export const EMAIL_TO_AAD = 'identity.email.to';
export const EMAIL_TOKEN_AAD = 'identity.email.token';

export interface Stage2Deps {
  readonly db: Kysely<IdentityDb>;
  readonly crypto: IdentityCrypto;
}

export interface ProfilePatch {
  readonly name?: string | undefined;
  readonly email?: string | undefined;
  readonly cpf?: string | undefined;
  /** AAAA-MM-DD. */
  readonly birth_date?: string | undefined;
}

export interface ConsumerProfileView {
  readonly consumer_id: string;
  readonly name: string;
  readonly phone_masked: string;
  readonly email: string | null;
  readonly email_verified: boolean;
  readonly cpf_masked: string | null;
  readonly birth_date: string | null;
  readonly profile_stage: 1 | 2;
}

const cpfRefused = () => new AppError('identity.cpf_invalid', 422);

/** "+5511987654321" → "+55 11 9****-4321". */
export const maskPhone = (e164: string): string => `+55 ${e164.slice(3, 5)} ${e164.slice(5, 6)}****-${e164.slice(-4)}`;
/** "12345678909" → "***.456.789-**". */
export const maskCpf = (cpf: string): string => `***.${cpf.slice(3, 6)}.${cpf.slice(6, 9)}-**`;

/** Idade completa em anos numa data (UTC), sem fuso: só a data civil. */
export function ageOn(birth: string, today: Date): number {
  const [y, m, d] = birth.split('-').map(Number) as [number, number, number];
  let age = today.getUTCFullYear() - y;
  if (today.getUTCMonth() + 1 < m || (today.getUTCMonth() + 1 === m && today.getUTCDate() < d)) age--;
  return age;
}

const validDate = (s: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const dt = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === s;
};

export async function getProfile(deps: Stage2Deps, consumerId: string): Promise<ConsumerProfileView> {
  const c = await deps.db.selectFrom('identity_consumer').selectAll().where('consumer_id', '=', uuidToBin(consumerId)).executeTakeFirst();
  if (!c || c.state !== 'active') throw new AppError('identity.token_invalid', 401);
  return view(deps.crypto, c);
}

function view(crypto: IdentityCrypto, c: Selectable<IdentityDb['identity_consumer']>): ConsumerProfileView {
  const open = (col: string, v: string | null) => (v ? crypto.open(`identity_consumer.${col}`, v) : null);
  const cpf = open('cpf', c.cpf);
  return {
    consumer_id: binToUuid(c.consumer_id),
    name: open('name', c.name) ?? '',
    phone_masked: maskPhone(open('phone', c.phone) ?? ''),
    email: open('email', c.email),
    email_verified: Boolean(c.email_verified_at),
    cpf_masked: cpf ? maskCpf(cpf) : null,
    birth_date: open('birth_date', c.birth_date),
    profile_stage: Number(c.profile_stage) as 1 | 2,
  };
}

export async function updateProfile(deps: Stage2Deps, consumerId: string, patch: ProfilePatch, opts: { readonly now?: Date } = {}): Promise<ConsumerProfileView> {
  const now = opts.now ?? new Date();
  return deps.db.transaction().execute(async (trx) => {
    const id = uuidToBin(consumerId);
    const c = await trx.selectFrom('identity_consumer').selectAll().where('consumer_id', '=', id).forUpdate().executeTakeFirst();
    if (!c || c.state !== 'active') throw new AppError('identity.token_invalid', 401);
    const set: Partial<Record<string, unknown>> = {};
    if (patch.name !== undefined) {
      const name = patch.name.trim().slice(0, 120);
      if (!name) throw new AppError('platform.validation', 400);
      set.name = deps.crypto.seal('identity_consumer.name', name);
    }
    if (patch.cpf !== undefined) {
      const cpf = normalizeCpf(patch.cpf);
      if (!cpf) throw cpfRefused();
      const hash = deps.crypto.hash('cpf', cpf);
      if (c.cpf_hmac && !timingSafeEqual(c.cpf_hmac, hash)) throw new AppError('identity.cpf_locked', 409);
      if (!c.cpf_hmac) {
        const other = await trx.selectFrom('identity_consumer').select('consumer_id').where('cpf_hmac', '=', hash).executeTakeFirst();
        if (other) throw cpfRefused(); // mesma resposta de CPF inválido: não revela a outra conta
        set.cpf = deps.crypto.seal('identity_consumer.cpf', cpf);
        set.cpf_hmac = hash;
      }
    }
    if (patch.birth_date !== undefined) {
      if (!validDate(patch.birth_date) || patch.birth_date > now.toISOString().slice(0, 10)) throw new AppError('platform.validation', 400);
      if (ageOn(patch.birth_date, now) < 18) throw new AppError('identity.underage', 422);
      const current = c.birth_date ? deps.crypto.open('identity_consumer.birth_date', c.birth_date) : null;
      if (current && current !== patch.birth_date) throw new AppError('identity.birth_date_locked', 409);
      if (!current) set.birth_date = deps.crypto.seal('identity_consumer.birth_date', patch.birth_date);
    }
    let sendTo: string | undefined;
    if (patch.email !== undefined) {
      const email = normalizeEmail(patch.email);
      if (!email) throw new AppError('identity.email_invalid', 422);
      const hash = deps.crypto.hash('email', email);
      if (!c.email_hmac || !timingSafeEqual(c.email_hmac, hash)) {
        set.email = deps.crypto.seal('identity_consumer.email', email);
        set.email_hmac = hash;
        set.email_verified_at = null;
        sendTo = email;
      }
    }
    if (Object.keys(set).length > 0) {
      await trx.updateTable('identity_consumer').set({ ...set, updated_at: now }).where('consumer_id', '=', id).execute();
    }
    if (sendTo) await requestEmailVerificationIn(trx, deps.crypto, { kind: 'consumer', subjectId: consumerId, email: sendTo, now });
    await completeIfReady(trx, id, now);
    const fresh = await trx.selectFrom('identity_consumer').selectAll().where('consumer_id', '=', id).executeTakeFirstOrThrow();
    return view(deps.crypto, fresh);
  });
}

/** Etapa 2 completa: CPF, nascimento e e-mail confirmado. Publica uma vez, na passagem para 2. */
async function completeIfReady(trx: Transaction<IdentityDb>, id: Buffer, now: Date): Promise<void> {
  const c = await trx.selectFrom('identity_consumer').select(['profile_stage', 'cpf_hmac', 'birth_date', 'email_verified_at']).where('consumer_id', '=', id).executeTakeFirstOrThrow();
  if (Number(c.profile_stage) === 2 || !c.cpf_hmac || !c.birth_date || !c.email_verified_at) return;
  await trx.updateTable('identity_consumer').set({ profile_stage: 2, updated_at: now }).where('consumer_id', '=', id).execute();
  await publish(trx, 'identity.consumer.profile_completed.v1', { consumer_id: binToUuid(id), profile_stage: 2 }, { correlationId: newId() });
}

const tokenHash = (token: string) => createHash('sha256').update(token, 'utf8').digest();

/** Link de uso único (24 h). O e-mail e o token vão cifrados para a fila `identity.email.send`. */
export async function requestEmailVerificationIn(
  trx: Transaction<IdentityDb>,
  crypto: IdentityCrypto,
  input: { readonly kind: 'consumer' | 'staff'; readonly subjectId: string; readonly email: string; readonly now: Date },
): Promise<void> {
  const token = randomBytes(32).toString('base64url');
  // Um link vigente por pessoa: os anteriores deixam de valer.
  await trx.updateTable('identity_email_verification').set({ used_at: input.now }).where('subject_kind', '=', input.kind).where('subject_id', '=', uuidToBin(input.subjectId)).where('used_at', 'is', null).execute();
  await trx
    .insertInto('identity_email_verification')
    .values({ token_hash: tokenHash(token), subject_kind: input.kind, subject_id: uuidToBin(input.subjectId), email_hmac: crypto.hash('email', input.email), expires_at: new Date(input.now.getTime() + EMAIL_LINK_TTL_MS), used_at: null })
    .execute();
  const env = createEnvelope({
    event_type: EMAIL_SEND_EVENT,
    data: { kind: input.kind, to_ciphertext: crypto.seal(EMAIL_TO_AAD, input.email), token_ciphertext: crypto.seal(EMAIL_TOKEN_AAD, token) },
    correlation_id: newId(),
    actor: { type: 'system', id: DOMAIN },
    tenant_id: null,
  });
  await enqueue(trx, DOMAIN, EMAIL_EXCHANGE, env);
}

/** Abre o link: vale uma vez, até 24 h, e só para o e-mail atual da conta. */
export async function confirmEmail(deps: Stage2Deps, token: string, now = new Date()): Promise<{ readonly kind: 'consumer' | 'staff'; readonly profile_stage?: 1 | 2 }> {
  const r = await deps.db.transaction().execute(async (trx) => {
    const v = await trx.selectFrom('identity_email_verification').selectAll().where('token_hash', '=', tokenHash(token)).forUpdate().executeTakeFirst();
    if (!v || v.used_at || v.expires_at.getTime() <= now.getTime()) return new AppError('identity.email_link_invalid', 400);
    await trx.updateTable('identity_email_verification').set({ used_at: now }).where('token_hash', '=', v.token_hash).execute();
    if (v.subject_kind === 'staff') {
      const s = await trx.updateTable('identity_staff_account').set({ email_verified_at: now }).where('account_id', '=', v.subject_id).where('email_hmac', '=', v.email_hmac).executeTakeFirst();
      return Number(s.numUpdatedRows) === 1 ? { kind: 'staff' as const } : new AppError('identity.email_link_invalid', 400);
    }
    const u = await trx.updateTable('identity_consumer').set({ email_verified_at: now, updated_at: now }).where('consumer_id', '=', v.subject_id).where('email_hmac', '=', v.email_hmac).executeTakeFirst();
    if (Number(u.numUpdatedRows) !== 1) return new AppError('identity.email_link_invalid', 400);
    await completeIfReady(trx, v.subject_id, now);
    const c = await trx.selectFrom('identity_consumer').select('profile_stage').where('consumer_id', '=', v.subject_id).executeTakeFirstOrThrow();
    return { kind: 'consumer' as const, profile_stage: Number(c.profile_stage) as 1 | 2 };
  });
  if (r instanceof AppError) throw r;
  return r;
}
