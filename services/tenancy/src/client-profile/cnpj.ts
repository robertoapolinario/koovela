import { AppError } from '@koovela/platform-errors';
import { validCnpj } from './profile.ts';

/**
 * Consulta pública de CNPJ pela BrasilAPI (spec 005, T062; research R7; REQ-NEG-060): razão social,
 * nome fantasia e endereço para o Proprietário confirmar. CNPJ é dado de empresa; o CPF nunca sai para
 * serviço externo. Sem resposta, o preenchimento é manual (Assumptions).
 */
export interface CnpjResult {
  readonly cnpj: string;
  readonly legal_name: string;
  readonly trade_name: string | null;
  readonly address: { readonly cep: string | null; readonly street: string | null; readonly number: string | null; readonly neighborhood: string | null; readonly city: string | null; readonly state: string | null } | null;
}

export async function lookupCnpj(cnpj: string, deps: { readonly baseUrl: string; readonly fetch?: typeof fetch }): Promise<CnpjResult | null> {
  const d = cnpj.replace(/\D/g, '');
  if (d.length !== 14 || !validCnpj(d)) throw new AppError('tenancy.cnpj_invalid', 422);
  const f = deps.fetch ?? fetch;
  const res = await f(`${deps.baseUrl.replace(/\/$/, '')}/api/cnpj/v1/${d}`, { signal: AbortSignal.timeout(5000) }).catch(() => undefined);
  if (!res?.ok) return null;
  const b = (await res.json()) as { razao_social?: string; nome_fantasia?: string; cep?: string; logradouro?: string; numero?: string; bairro?: string; municipio?: string; uf?: string };
  if (!b.razao_social) return null;
  return {
    cnpj: d,
    legal_name: b.razao_social,
    trade_name: b.nome_fantasia || null,
    address: { cep: b.cep?.replace(/\D/g, '') || null, street: b.logradouro || null, number: b.numero || null, neighborhood: b.bairro || null, city: b.municipio || null, state: b.uf || null },
  };
}
