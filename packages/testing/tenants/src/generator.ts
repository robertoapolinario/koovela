import { schemaNameFor } from '@koovela/platform-tenancy';

/**
 * Tenants sintéticos determinísticos (spec 002, T022; REQ-TEN-060; data-model.md `tenant.synthetic`):
 * a mesma semente gera os mesmos `tenant_id` em toda máquina. 3 no ambiente local e no CI, 50 em
 * staging; a lista menor é sempre o começo da maior.
 */
export const DEFAULT_TENANT_SEED = 20261125;
/** Instante fixo dos UUIDv7 sintéticos (um milissegundo por tenant, em ordem). */
const BASE_MS = Date.UTC(2026, 0, 1);

export const SYNTHETIC_TENANTS = { local: 3, ci: 3, staging: 50 } as const;

export interface SyntheticTenant {
  readonly tenant_id: string;
  readonly schema_name: string;
  readonly synthetic: true;
}

/** PRNG pequeno e estável (mulberry32), suficiente para bits aleatórios reproduzíveis. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (t ^ (t >>> 14)) >>> 0;
  };
}

function uuidv7(ms: number, next: () => number): string {
  const b = new Uint8Array(16);
  for (let i = 0; i < 6; i += 1) b[i] = Math.floor(ms / 2 ** (8 * (5 - i))) & 0xff;
  for (let i = 6; i < 16; i += 4) {
    const r = next();
    for (let j = 0; j < 4 && i + j < 16; j += 1) b[i + j] = (r >>> (8 * j)) & 0xff;
  }
  b[6] = ((b[6] as number) & 0x0f) | 0x70; // versão 7
  b[8] = ((b[8] as number) & 0x3f) | 0x80; // variante RFC 9562
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function generateTenants(n: number, seed = DEFAULT_TENANT_SEED): SyntheticTenant[] {
  const next = prng(seed);
  return Array.from({ length: n }, (_, i) => {
    const tenant_id = uuidv7(BASE_MS + i, next);
    return { tenant_id, schema_name: schemaNameFor(tenant_id), synthetic: true as const };
  });
}

/**
 * Gera e provisiona `n` tenants, em ordem, pelo executor recebido. O provisionamento real
 * (`provision.ts`, T031) e o comando `pnpm koovela tenant seed` (T067) chegam nas histórias.
 */
export async function seedTenants(
  n: number,
  provision: (t: SyntheticTenant) => Promise<void>,
  seed = DEFAULT_TENANT_SEED,
): Promise<SyntheticTenant[]> {
  const tenants = generateTenants(n, seed);
  for (const t of tenants) await provision(t);
  return tenants;
}
