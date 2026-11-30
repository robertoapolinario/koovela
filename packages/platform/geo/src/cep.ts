import { AppError } from '@koovela/platform-errors';

/**
 * CEP pela BrasilAPI (spec 005, research R6; gratuita): rua, bairro, cidade e UF. Só o CEP sai para o
 * serviço externo; o número e o complemento nunca.
 */
export interface CepResult {
  readonly cep: string;
  readonly street: string | null;
  readonly neighborhood: string | null;
  readonly city: string;
  readonly state: string;
}

export const normalizeCep = (cep: string): string | undefined => {
  const d = cep.replace(/\D/g, '');
  return d.length === 8 ? d : undefined;
};

export async function lookupCep(cep: string, deps: { readonly baseUrl: string; readonly fetch?: typeof fetch; readonly timeoutMs?: number }): Promise<CepResult | null> {
  const c = normalizeCep(cep);
  if (!c) throw new AppError('tenancy.cep_invalid', 422);
  const f = deps.fetch ?? fetch;
  const res = await f(`${deps.baseUrl.replace(/\/$/, '')}/api/cep/v2/${c}`, { signal: AbortSignal.timeout(deps.timeoutMs ?? 4000) }).catch(() => undefined);
  if (!res || res.status === 404) return null;
  if (!res.ok) return null;
  const b = (await res.json()) as { street?: string; neighborhood?: string; city?: string; state?: string };
  if (!b.city || !b.state) return null;
  return { cep: c, street: b.street || null, neighborhood: b.neighborhood || null, city: b.city, state: b.state };
}
