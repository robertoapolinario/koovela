/**
 * Resolvedor de schema e contexto de tenant (spec 002, R6 e R7): `TenantContext`, `db.forTenant()`,
 * `db.global(space)`, gating por estado e prefixos de tenant em cache, lock, fila, storage e log.
 * Única porta de acesso ao banco para o código de domínio (REQ-TEN-040). Implementado na Fase 2.
 */
export {};
