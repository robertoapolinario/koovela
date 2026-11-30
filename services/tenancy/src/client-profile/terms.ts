import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { TenancyDb, TenantSchemaDb } from '../db.ts';
import type { TenancyCrypto } from '../crypto.ts';
import { audit, publishEvent, type Caller } from '../business/context.ts';
import { markTerms } from '../business/readiness.ts';

/**
 * Termos de uso e política de privacidade (spec 005, T016; REQ-NEG-061/062; CONST 5):
 *   - documentos versionados no espaço global (`tenancy_terms_document`: tipo, versão, URL, SHA-256,
 *     vigência); vale a versão mais recente já em vigor;
 *   - aceite só de inclusão no schema do tenant, com hash, versão, pessoa, IP e aparelho (cifrados) e
 *     horário, auditado e publicado (`tenancy.terms.accepted.v1`), na mesma transação;
 *   - versão nova em vigor sem aceite → o painel fica bloqueado até aceitar (gateway, T063).
 */
export type DocType = 'terms' | 'privacy';
export const DOC_TYPES: readonly DocType[] = ['terms', 'privacy'];

export interface CurrentTerm {
  readonly document_type: DocType;
  readonly version: string;
  readonly url: string;
  readonly sha256: string;
  readonly accepted: boolean;
}

export async function currentDocuments(platform: Kysely<TenancyDb>, now = new Date()) {
  const rows = await platform.selectFrom('tenancy_terms_document').selectAll().where('effective_at', '<=', now).orderBy('effective_at', 'desc').execute();
  const out = new Map<DocType, (typeof rows)[number]>();
  for (const r of rows) if (!out.has(r.document_type)) out.set(r.document_type, r);
  return out;
}

export async function currentTerms(platform: Kysely<TenancyDb>, tenant: Kysely<TenantSchemaDb>, now = new Date()): Promise<CurrentTerm[]> {
  const docs = await currentDocuments(platform, now);
  const out: CurrentTerm[] = [];
  for (const [type, d] of docs) {
    const acc = await tenant.selectFrom('tenancy_terms_acceptance').select('acceptance_id').where('document_type', '=', type).where('version', '=', d.version).where('document_sha256', '=', d.sha256).executeTakeFirst();
    out.push({ document_type: type, version: d.version, url: d.url, sha256: d.sha256, accepted: Boolean(acc) });
  }
  return out.sort((a, b) => a.document_type.localeCompare(b.document_type));
}

/** Há versão em vigor ainda não aceita? (portão do painel, T063). */
export async function termsPending(platform: Kysely<TenancyDb>, tenant: Kysely<TenantSchemaDb>, now = new Date()): Promise<boolean> {
  const t = await currentTerms(platform, tenant, now);
  return t.length > 0 && t.some((x) => !x.accepted);
}

export async function acceptTerms(
  deps: { readonly platform: Kysely<TenancyDb>; readonly tenant: Kysely<TenantSchemaDb>; readonly crypto: TenancyCrypto; readonly now?: () => Date },
  c: Caller,
  input: { readonly documentType: DocType; readonly version: string; readonly sha256: string },
): Promise<{ acceptance_id: string; accepted_at: string }> {
  const now = deps.now?.() ?? new Date();
  const doc = await deps.platform.selectFrom('tenancy_terms_document').selectAll().where('document_type', '=', input.documentType).where('version', '=', input.version).executeTakeFirst();
  if (!doc || doc.effective_at.getTime() > now.getTime()) throw new AppError('tenancy.terms_unknown', 404);
  if (doc.sha256 !== input.sha256.toLowerCase()) throw new AppError('tenancy.terms_hash_mismatch', 409);
  const id = newId();
  await deps.tenant.transaction().execute(async (trx) => {
    await trx
      .insertInto('tenancy_terms_acceptance')
      .values({
        acceptance_id: uuidToBin(id),
        document_type: input.documentType,
        version: doc.version,
        document_sha256: doc.sha256,
        person_id: uuidToBin(c.accountId),
        ip: deps.crypto.seal('tenancy_terms_acceptance.ip', c.ip),
        device: deps.crypto.seal('tenancy_terms_acceptance.device', (c.device ?? 'desconhecido').slice(0, 300)),
        accepted_at: now,
      })
      .execute();
    await audit(trx, c, { action: 'tenant.terms.accept', target: { type: 'terms_document', id: `${input.documentType}:${doc.version}` }, details: { document_sha256: doc.sha256 } });
    await publishEvent(trx, 'tenancy.terms.accepted.v1', { document_type: input.documentType, version: doc.version, person_id: c.accountId }, c);
  });
  const pending = await termsPending(deps.platform, deps.tenant, now);
  await markTerms(deps.tenant, !pending);
  return { acceptance_id: id, accepted_at: now.toISOString() };
}

/** `pnpm koovela terms publish --version` (T016): nova versão em vigor (o painel pede o aceite). */
export async function publishTermsDocument(platform: Kysely<TenancyDb>, input: { readonly documentType: DocType; readonly version: string; readonly url: string; readonly sha256: string; readonly effectiveAt?: Date | undefined }): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(input.sha256)) throw new AppError('tenancy.terms_hash_mismatch', 422);
  await platform
    .insertInto('tenancy_terms_document')
    .values({ document_type: input.documentType, version: input.version, url: input.url, sha256: input.sha256, effective_at: input.effectiveAt ?? new Date() })
    .execute();
}

export const acceptanceIdOf = (b: Buffer) => binToUuid(b);
