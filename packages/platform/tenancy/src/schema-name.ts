/**
 * Nome do schema de um tenant (REQ-TEN-002; data-model.md `tenant.schema_name`): `t_<hex32>`,
 * derivado só do `tenant_id` (UUIDv7), nunca do nome, do slug ou de outro dado do negócio.
 * Com 34 caracteres, cabe no limite de 64 do MySQL e no padrão `t\_%` dos grants (research R1).
 */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SCHEMA = /^t_([0-9a-f]{32})$/;

export function isTenantId(value: string): boolean {
  return UUID_V7.test(value.toLowerCase());
}

/** Valida e normaliza um `tenant_id` (UUIDv7, minúsculo). */
export function assertTenantId(value: string): string {
  const id = value.toLowerCase();
  if (!UUID_V7.test(id)) throw new Error('tenant_id inválido: esperado UUIDv7');
  return id;
}

export function schemaNameFor(tenantId: string): string {
  return `t_${assertTenantId(tenantId).replace(/-/g, '')}`;
}

/** Caminho inverso; `undefined` para o que não é schema de tenant (globais, cópias `r_`/`o_`). */
export function parseSchemaName(name: string): string | undefined {
  const hex = SCHEMA.exec(name)?.[1];
  if (!hex) return undefined;
  const id = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  return isTenantId(id) ? id : undefined;
}
