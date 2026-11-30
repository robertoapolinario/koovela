import { parseArgs } from './args.ts';
import { callCore, CoreError, type CallCore } from './core-client.ts';

/**
 * `pnpm koovela fake-event <tipo> --tenant <uuid> --business <uuid>` (spec 005, T027): simula, só em
 * local e teste, os eventos das specs 006 e 007 que a prontidão de publicação consome, até elas
 * existirem (quickstart §1).
 */
export const FAKE_EVENT_HELP = `uso: pnpm koovela fake-event <catalog.service.published.v1 | workforce.professional.availability_set.v1> --tenant <uuid> --business <uuid>`;
const TYPES = ['catalog.service.published.v1', 'workforce.professional.availability_set.v1'];

export async function fakeEventCommand(argv: readonly string[], call: CallCore = callCore): Promise<number> {
  const { positional, flags } = parseArgs(argv);
  const type = positional[0];
  if (!type || !TYPES.includes(type) || typeof flags.tenant !== 'string' || typeof flags.business !== 'string') {
    console.log(FAKE_EVENT_HELP);
    return 2;
  }
  const data = type.startsWith('catalog.') ? { item_kind: 'service', item_id: crypto.randomUUID(), business_id: flags.business } : { professional_id: crypto.randomUUID(), business_id: flags.business, branch_ids: [] };
  try {
    const r = await call<{ event_id: string }>({ method: 'POST', path: '/v1/internal/tenancy/fake-events', body: { tenant_id: flags.tenant, event_type: type, data } });
    console.log(`✔ ${type} enfileirado (${r.event_id})`);
    return 0;
  } catch (e) {
    console.error(`✖ ${e instanceof CoreError ? `${e.status} ${e.code}` : (e as Error).message}`);
    return 1;
  }
}
