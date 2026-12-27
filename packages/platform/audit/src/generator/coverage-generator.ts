import { mkdirSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

/**
 * Gera `services/<domínio>/src/__generated__/audit-coverage.int.test.ts` (spec 004, T013) a partir de
 * `packages/contracts/rbac/permissions.yaml` (ações com `audit_category`) e dos contratos OpenAPI
 * (rotas de cada domínio). `--check` falha se algum arquivo gerado estiver desatualizado.
 * Uso: node packages/platform/audit/src/generator/coverage-generator.ts [--check]
 */
const root = fileURLToPath(new URL('../../../../../', import.meta.url));
const METHODS = ['get', 'put', 'post', 'patch', 'delete'];
/** Contrato → domínio dono das rotas. */
const OWNER: Readonly<Record<string, string>> = {
  'identity.openapi.yaml': 'identity',
  'tenancy.openapi.yaml': 'tenancy',
  'business.openapi.yaml': 'tenancy',
  'backoffice-audit-flags.openapi.yaml': 'backoffice',
  'catalog.openapi.yaml': 'catalog',
  'workforce.openapi.yaml': 'workforce',
  'availability.openapi.yaml': 'scheduling',
  'appointments.openapi.yaml': 'scheduling',
  'reviews.openapi.yaml': 'engagement',
  'care-records.openapi.yaml': 'engagement',
};

export function auditedActionsByDomain(matrixYaml: string, contracts: ReadonlyMap<string, string>): Map<string, string[]> {
  const actions = (parse(matrixYaml) as { actions: Record<string, { audit_category?: string }> }).actions;
  const out = new Map<string, Set<string>>();
  for (const [file, text] of contracts) {
    const domain = OWNER[file];
    if (!domain) continue;
    const doc = parse(text) as { paths?: Record<string, Record<string, { 'x-koovela-action'?: string }>> };
    for (const item of Object.values(doc.paths ?? {})) {
      for (const m of METHODS) {
        const action = item[m]?.['x-koovela-action'];
        if (action && actions[action]?.audit_category) {
          if (!out.has(domain)) out.set(domain, new Set());
          out.get(domain)?.add(action);
        }
      }
    }
  }
  return new Map([...out].map(([d, s]) => [d, [...s].sort()]));
}

export function renderCoverageTest(domain: string, actions: readonly string[]): string {
  return `// Gerado por \`pnpm audit:generate\` (packages/platform/audit/src/generator). Não edite.
// Spec 004, T013 (REQ-AUD-001/006, SC-001): uma ação auditada com rota exige cenário e exatamente um registro por alvo.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditCoverage } from '../audit-coverage.scenarios.ts';

const ACTIONS = ${JSON.stringify(actions)} as const;
type Harness = Awaited<ReturnType<typeof auditCoverage.setup>>;
let h: Harness;
beforeAll(async () => {
  h = await auditCoverage.setup();
}, 180_000);
afterAll(async () => h?.stop());

describe('cobertura de auditoria (${domain})', () => {
  it('toda ação auditada com rota tem cenário', () => {
    expect(ACTIONS.filter((a) => !(a in auditCoverage.scenarios))).toEqual([]);
  });

  it.each(ACTIONS)('%s gera exatamente um registro por alvo', async (action) => {
    const scenario = auditCoverage.scenarios[action];
    if (!scenario) throw new Error(\`sem cenário para \${action}\`);
    const before = (await h.auditRecords()).length;
    const result = await scenario(h);
    const fresh = (await h.auditRecords()).slice(before).filter((r) => r.action === action);
    expect(fresh).toHaveLength((result && result.targets) || 1);
    expect(new Set(fresh.map((r) => r.correlation_id)).size).toBe(1);
    for (const r of fresh) expect(r).toMatchObject({ action, result: 'allowed', source_domain: '${domain}' });
  });
});
`;
}

function main() {
  const check = process.argv.includes('--check');
  const dir = `${root}packages/contracts/openapi/`;
  const contracts = new Map(readdirSync(dir).filter((f) => f.endsWith('.yaml')).map((f) => [f, readFileSync(dir + f, 'utf8')] as const));
  const byDomain = auditedActionsByDomain(readFileSync(`${root}packages/contracts/rbac/permissions.yaml`, 'utf8'), contracts);
  const stale: string[] = [];
  for (const [domain, actions] of byDomain) {
    const path = `${root}services/${domain}/src/__generated__/audit-coverage.int.test.ts`;
    const text = renderCoverageTest(domain, actions);
    if (check) {
      if (!existsSync(path) || readFileSync(path, 'utf8') !== text) stale.push(path.slice(root.length));
      continue;
    }
    mkdirSync(`${root}services/${domain}/src/__generated__`, { recursive: true });
    writeFileSync(path, text);
  }
  if (stale.length > 0) {
    console.error(`✖ audit-coverage desatualizado: ${stale.join(', ')} (rode pnpm audit:generate)`);
    process.exit(1);
  }
  const total = [...byDomain.values()].reduce((n, a) => n + a.length, 0);
  console.log(`✔ audit-coverage: ${total} ações auditadas com rota em ${byDomain.size} domínios${check ? ' em dia' : ', testes gerados'}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
