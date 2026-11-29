import type { Kysely } from 'kysely';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { BackofficeCrypto } from '../crypto.ts';
import type { BackofficeDb } from '../db.ts';

/**
 * Cadastro de pessoas da trilha (spec 004, T020; REQ-AUD-014; data-model.md
 * `backoffice_audit_subject.display_name`, `backoffice_audit_subject.email`,
 * `backoffice_audit_subject.anonymized_at`): a trilha guarda só identificadores; o nome e o e-mail de
 * exibição ficam aqui, cifrados, e a spec 022 apaga ou anonimiza sem tocar na cadeia.
 */
export interface SubjectInput {
  readonly subjectId: string;
  readonly displayName?: string | null | undefined;
  readonly email?: string | null | undefined;
}

export async function upsertSubject(db: Kysely<BackofficeDb>, crypto: BackofficeCrypto, s: SubjectInput, now = new Date()): Promise<void> {
  const display_name = s.displayName ? crypto.seal('backoffice_audit_subject.display_name', s.displayName.slice(0, 120)) : null;
  const email = s.email ? crypto.seal('backoffice_audit_subject.email', s.email.trim().toLowerCase()) : null;
  const existing = await db.selectFrom('backoffice_audit_subject').select('anonymized_at').where('subject_id', '=', uuidToBin(s.subjectId)).executeTakeFirst();
  // Anonimizado não volta a ter nome (pedido do titular, spec 022).
  if (existing?.anonymized_at) return;
  await db
    .insertInto('backoffice_audit_subject')
    .values({ subject_id: uuidToBin(s.subjectId), display_name, email, anonymized_at: null, updated_at: now })
    .onDuplicateKeyUpdate({ display_name, email, updated_at: now })
    .execute();
}

/** Apaga nome e e-mail (spec 022). A trilha continua com o identificador, e a cadeia não muda. */
export async function anonymizeSubject(db: Kysely<BackofficeDb>, subjectId: string, now = new Date()): Promise<void> {
  await db
    .insertInto('backoffice_audit_subject')
    .values({ subject_id: uuidToBin(subjectId), display_name: null, email: null, anonymized_at: now, updated_at: now })
    .onDuplicateKeyUpdate({ display_name: null, email: null, anonymized_at: now, updated_at: now })
    .execute();
}

/** Nomes de exibição de um conjunto de identificadores (para a G10 e a trilha do painel). */
export async function displayNames(db: Kysely<BackofficeDb>, crypto: BackofficeCrypto, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const rows = await db.selectFrom('backoffice_audit_subject').select(['subject_id', 'display_name']).where('subject_id', 'in', unique.map(uuidToBin)).where('anonymized_at', 'is', null).execute();
  return new Map(rows.filter((r) => r.display_name).map((r) => [binToUuid(r.subject_id), crypto.open('backoffice_audit_subject.display_name', r.display_name as string)] as const));
}
