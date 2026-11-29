import { loadKeys } from '@koovela/platform-config';
import { parseArgs } from './args.ts';
import { callCore, CoreError, type CallCore } from './core-client.ts';

/**
 * `pnpm koovela audit <subcomando>` (spec 004):
 *   - `import-provisional` (T019; REQ-AUD-007, SC-008): pede ao `tenancy` e ao `identity` que publiquem
 *     os próprios registros provisórios na trilha, pelo próprio outbox (nenhum serviço lê a tabela de
 *     outro). Repetir não duplica.
 *   - `verify --date AAAA-MM-DD` (T027): verificação da cadeia do dia e selo, sob demanda.
 */
export const AUDIT_HELP = `uso: pnpm koovela audit <subcomando>

  import-provisional            migra os registros provisórios da 002 e da 003 para a trilha
  verify --date <AAAA-MM-DD>    confere a cadeia do dia e grava o selo (today = hoje, UTC)`;

type Tokens = () => { tenancy?: string | undefined; identity?: string | undefined; backoffice?: string | undefined };
const tokensFromConfig: Tokens = () => {
  const k = loadKeys(['TENANCY_SERVICE_TOKEN', 'IDENTITY_SERVICE_TOKEN', 'GATEWAY_SERVICE_TOKEN']);
  return { tenancy: k.TENANCY_SERVICE_TOKEN, identity: k.IDENTITY_SERVICE_TOKEN, backoffice: k.GATEWAY_SERVICE_TOKEN };
};

export async function auditCommand(argv: readonly string[], call: CallCore = callCore, tokens: Tokens = tokensFromConfig): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const t = tokens();
  try {
    if (positional[0] === 'import-provisional') {
      const tenancy = await call<{ exported: number }>({ method: 'POST', path: '/v1/internal/tenancy/audit/export-provisional', headers: t.tenancy ? { authorization: `Bearer ${t.tenancy}` } : {} });
      const identity = await call<{ exported: number }>({ method: 'POST', path: '/v1/internal/identity/audit/export-provisional', headers: t.identity ? { authorization: `Bearer ${t.identity}` } : {} });
      console.log(`✔ registros provisórios publicados na trilha: tenancy ${tenancy.exported}, identity ${identity.exported} (total ${tenancy.exported + identity.exported}).`);
      console.log('  A trilha central os recebe em até 30 s; confira em G10 filtrando por domínio de origem.');
      return 0;
    }
    if (positional[0] === 'verify') {
      const raw = typeof flags.date === 'string' ? flags.date : 'today';
      const date = raw === 'today' ? new Date().toISOString().slice(0, 10) : raw;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        console.error('✖ --date no formato AAAA-MM-DD (ou today)');
        return 2;
      }
      const r = await call<{ seal_date: string; record_count: number; broken_seq: number | null; status: string; external_uri: string | null }>({
        method: 'POST',
        path: `/v1/internal/backoffice/audit/seals/${date}/verify`,
        headers: t.backoffice ? { 'x-koovela-gateway-token': t.backoffice } : {},
      });
      if (r.broken_seq !== null) {
        console.error(`✖ cadeia quebrada em ${r.seal_date}: primeiro registro inconsistente seq=${r.broken_seq}. Veja docs/ops/runbooks/cadeia-auditoria-quebrada.md`);
        return 1;
      }
      console.log(`✔ cadeia de ${r.seal_date} íntegra: ${r.record_count} registros; selo ${r.status}${r.external_uri ? ` em ${r.external_uri}` : ''}`);
      return 0;
    }
  } catch (e) {
    console.error(`✖ ${e instanceof CoreError ? `${e.status} ${e.code}` : (e as Error).message}`);
    return 1;
  }
  console.log(AUDIT_HELP);
  return 2;
}
