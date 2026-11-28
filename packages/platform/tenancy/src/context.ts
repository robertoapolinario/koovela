import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { currentContext, runWithContext, type RequestContext } from '@koovela/platform-tenant-context';
import { assertTenantId } from './schema-name.ts';

/**
 * Contexto de tenant (research R6; REQ-TEN-041/042), sobre o AsyncLocalStorage reservado em
 * `@koovela/platform-tenant-context`. Nesta spec o tenant entra por fixture de teste e por comando
 * operacional; a resolução a partir do token, na borda, é da spec 003.
 */
export const TENANT_HEADER = 'x-tenant-id';

export const contextMissing = (): AppError => new AppError('tenancy.context_missing', 400);

/** Roda `fn` com o tenant no contexto, preservando o `request_id` e o `correlation_id` correntes. */
export function runWithTenant<T>(tenantId: string, fn: () => T, base: Partial<RequestContext> = {}): T {
  const current = currentContext();
  const ctx: RequestContext = {
    request_id: base.request_id ?? current?.request_id ?? randomUUID(),
    correlation_id: base.correlation_id ?? current?.correlation_id ?? randomUUID(),
    tenant_id: assertTenantId(tenantId),
  };
  return runWithContext(ctx, fn);
}

export function currentTenant(): string | undefined {
  return currentContext()?.tenant_id;
}

/** Tenant do contexto; sem ele, recusa com `tenancy.context_missing`. Não existe tenant padrão. */
export function requireTenant(): string {
  const t = currentTenant();
  if (!t) throw contextMissing();
  return t;
}

/** Cabeçalho para chamadas HTTP internas entre domínios. Vazio sem tenant no contexto. */
export function tenantHeaders(): Record<string, string> {
  const t = currentTenant();
  return t ? { [TENANT_HEADER]: t } : {};
}

/** Restaura o tenant de uma chamada HTTP interna. Sem cabeçalho, roda sem tenant. */
export function runWithTenantFromHeaders<T>(headers: Readonly<Record<string, unknown>>, fn: () => T): T {
  const raw = Object.entries(headers).find(([k]) => k.toLowerCase() === TENANT_HEADER)?.[1];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return typeof value === 'string' && value !== '' ? runWithTenant(value, fn) : fn();
}

/** Restaura o tenant de uma mensagem (envelope da 001: `tenant_id` e `correlation_id`). */
export function runWithTenantFromMessage<T>(env: { readonly tenant_id?: string | null | undefined; readonly correlation_id: string }, fn: () => T): T {
  if (!env.tenant_id) return fn();
  return runWithTenant(env.tenant_id, fn, { correlation_id: env.correlation_id });
}
