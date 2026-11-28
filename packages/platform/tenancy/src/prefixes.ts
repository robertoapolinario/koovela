import { requireTenant, TENANT_HEADER } from './context.ts';

/**
 * Prefixos de tenant aplicados automaticamente (REQ-TEN-043; research R7). O tenant vem sempre do
 * contexto, nunca de parâmetro, e é a primeira parte da chave: uma parte vinda de dado do usuário
 * não consegue apontar para outro tenant. O logger já leva o `tenant_id` do contexto
 * (`@koovela/platform-logger` com `context: currentContext`), e o envelope e o publicador da outbox
 * o levam sozinhos (`@koovela/platform-outbox`).
 */
const MYSQL_LOCK_MAX = 64;

function parts(values: readonly string[], forbidden: RegExp): string[] {
  for (const v of values) {
    if (v === '' || forbidden.test(v)) throw new Error(`parte de chave inválida: ${JSON.stringify(v)}`);
  }
  return [...values];
}

/** Chave de cache: `t:{tenant_id}:…`. */
export function redisKey(...values: string[]): string {
  return ['t', requireTenant(), ...parts(values, /[\s:]/)].join(':');
}

/**
 * Chave de Redis de dado global por definição, fora de qualquer tenant (spec 003: limites do OTP do
 * consumidor global, revogação de sessão). Uso explícito: a regra de lint aceita esta função no lugar
 * de `redisKey`, e a revisão vê que a chave não tem tenant de propósito.
 */
export function globalKey(...values: string[]): string {
  if (values.length === 0 || values.some((v) => v.length === 0 || /\s/.test(v))) throw new Error('chave global inválida');
  return values.join(':');
}

/** Nome de lock (`GET_LOCK` ou Redis), com o tenant e no máximo 64 caracteres. */
export function lockKey(...values: string[]): string {
  const key = ['t', requireTenant(), ...parts(values, /[\s:]/)].join(':');
  if (key.length > MYSQL_LOCK_MAX) throw new Error(`nome de lock acima de ${MYSQL_LOCK_MAX} caracteres: ${key.length}`);
  return key;
}

/** Cabeçalhos AMQP com o tenant (o envelope também leva `tenant_id`). */
export function amqpHeaders(): Record<string, string> {
  return { [TENANT_HEADER]: requireTenant() };
}

/** Chave de objeto no storage: `tenants/{tenant_id}/…`. */
export function objectKey(...values: string[]): string {
  return ['tenants', requireTenant(), ...parts(values, /[\s/\\]|^\.\.?$|\.\./)].join('/');
}
