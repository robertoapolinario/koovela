import type { Kysely } from 'kysely';
import { AppError } from '@koovela/platform-errors';
import { uuidToBin } from '@koovela/platform-tenancy';
import type { TenantSchemaDb } from '../db.ts';
import type { TenancyCrypto } from '../crypto.ts';
import { audit, type Caller } from '../business/context.ts';

/**
 * Dados cadastrais do Cliente (spec 005, T061; REQ-NEG-060/063/070/071): pessoa física (CPF) ou jurídica
 * (CNPJ), validados pelo dígito verificador, cifrados e com HMAC de busca; razão social, nome fantasia
 * e endereço fiscal (cifrado). Só o Proprietário edita, com registro na trilha. O recebedor é por
 * negócio (`tenancy_business.payee_level = business`, PEN-11), implementado na 012.
 */
export function validCpf(cpf: string): boolean {
  const d = cpf.replace(/\D/g, '');
  if (d.length !== 11 || /^(\d)\1{10}$/.test(d)) return false;
  const dv = (n: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s += Number(d[i]) * (n + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return dv(9) === Number(d[9]) && dv(10) === Number(d[10]);
}

export function validCnpj(cnpj: string): boolean {
  const d = cnpj.replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
  const calc = (n: number) => {
    const w = n === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    const s = w.reduce((acc, x, i) => acc + x * Number(d[i]), 0);
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

export interface ProfileInput {
  readonly personType: 'individual' | 'company';
  readonly document: string;
  readonly legalName: string;
  readonly tradeName?: string | undefined;
  readonly fiscalAddress?: Record<string, unknown> | undefined;
}

export interface ProfileView {
  readonly person_type: 'individual' | 'company' | null;
  readonly document_masked: string | null;
  readonly legal_name: string | null;
  readonly trade_name: string | null;
  readonly fiscal_address: Record<string, unknown> | null;
  readonly onboarding_path: 'solo' | 'network';
}

const mask = (d: string) => (d.length === 11 ? `***.${d.slice(3, 6)}.${d.slice(6, 9)}-**` : `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12)}`);

/** Documento formatado para o texto de consentimento (spec 020, D73): CNPJ ou CPF mascarado, nunca CPF completo. */
export function formatConsentDocument(personType: 'individual' | 'company', rawDocument: string): string {
  const digits = rawDocument.replace(/\D/g, '');
  return personType === 'individual' ? `CPF ${mask(digits)}` : `CNPJ ${mask(digits)}`;
}

export async function getProfile(tenant: Kysely<TenantSchemaDb>, crypto: TenancyCrypto, tenantId: string): Promise<ProfileView> {
  const p = await tenant.selectFrom('tenancy_client_profile').selectAll().where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirst();
  if (!p) throw new AppError('platform.not_found', 404);
  const doc = p.document ? crypto.open('tenancy_client_profile.document', p.document) : null;
  return {
    person_type: p.person_type,
    document_masked: doc ? mask(doc) : null,
    legal_name: p.legal_name,
    trade_name: p.trade_name,
    fiscal_address: p.fiscal_address ? (JSON.parse(crypto.open('tenancy_client_profile.fiscal_address', p.fiscal_address)) as Record<string, unknown>) : null,
    onboarding_path: p.onboarding_path,
  };
}

export async function upsertProfile(deps: { readonly tenant: Kysely<TenantSchemaDb>; readonly crypto: TenancyCrypto }, c: Caller, input: ProfileInput): Promise<ProfileView> {
  const doc = input.document.replace(/\D/g, '');
  const ok = input.personType === 'individual' ? doc.length === 11 && validCpf(doc) : doc.length === 14 && validCnpj(doc);
  if (!ok) throw new AppError(input.personType === 'individual' ? 'tenancy.cpf_invalid' : 'tenancy.cnpj_invalid', 422);
  const legal = input.legalName.trim();
  if (!legal || legal.length > 160) throw new AppError('platform.validation', 400);
  await deps.tenant.transaction().execute(async (trx) => {
    const values = {
      person_type: input.personType,
      document: deps.crypto.seal('tenancy_client_profile.document', doc),
      document_hmac: deps.crypto.documentHmac(doc),
      legal_name: legal,
      trade_name: input.tradeName?.trim().slice(0, 160) || null,
      fiscal_address: input.fiscalAddress ? deps.crypto.seal('tenancy_client_profile.fiscal_address', JSON.stringify(input.fiscalAddress)) : null,
      updated_at: new Date(),
    };
    const r = await trx.updateTable('tenancy_client_profile').set(values).where('tenant_id', '=', uuidToBin(c.tenantId)).executeTakeFirst();
    if (Number(r.numUpdatedRows) === 0) throw new AppError('platform.not_found', 404);
    // Na trilha só o tipo: documento e endereço nunca vão para log, evento ou auditoria.
    await audit(trx, c, { action: 'tenant.client_profile.update', target: { type: 'client_profile', id: c.tenantId }, details: { person_type: input.personType } });
  });
  return getProfile(deps.tenant, deps.crypto, c.tenantId);
}
