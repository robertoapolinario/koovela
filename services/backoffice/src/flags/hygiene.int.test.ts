import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { runHygiene } from './hygiene.ts';
import { syncDefinitions } from './sync.ts';

// T057 — marca `expired` e `unused`, volta a `active` quando usada de novo, e avisa (evento)
// (data-model.md `backoffice_feature_flag.state`, `backoffice_feature_flag.last_evaluated_at`).
let env: BackofficeEnv;
const day = 86_400_000;
beforeAll(async () => {
  env = await startBackoffice();
  await syncDefinitions(env.db, { write: async () => undefined }, 'production', new Date('2026-06-01T00:00:00Z'));
  await env.db.updateTable('backoffice_feature_flag_version').set({ created_at: new Date('2026-06-01T00:00:00Z') }).execute();
}, 180_000);
afterAll(async () => env?.stop());

const stateOf = async (k: string) => (await env.db.selectFrom('backoffice_feature_flag').select('state').where('flag_key', '=', k).executeTakeFirstOrThrow()).state;

describe('higiene das flags', () => {
  it('data de remoção vencida → expired; 30 dias sem uso → unused; usada → active', async () => {
    const now = new Date('2027-04-10T00:00:00Z');
    const used = new Map<string, Date>([['payments.checkout_kill', new Date(now.getTime() - 2 * day)]]);
    const r = await runHygiene({ db: env.db, lastUse: async (k) => used.get(k) ?? null, now: () => now });
    expect(r.expired).toContain('platform.example_banner');
    expect(r.unused).toContain('discovery.home_tab');
    expect(await stateOf('payments.checkout_kill')).toBe('active');
    const last = await env.db.selectFrom('backoffice_feature_flag').select('last_evaluated_at').where('flag_key', '=', 'payments.checkout_kill').executeTakeFirstOrThrow();
    expect(new Date(last.last_evaluated_at as Date).toISOString()).toBe(used.get('payments.checkout_kill')?.toISOString());
    const events = (await env.db.selectFrom('backoffice_outbox').select('event_type').execute()).map((e) => e.event_type);
    expect(events).toEqual(expect.arrayContaining(['backoffice.feature_flag.expired.v1', 'backoffice.feature_flag.unused.v1']));
  });

  it('flag sem uso que volta a ser consultada fica ativa de novo', async () => {
    const now = new Date('2027-04-12T00:00:00Z');
    const r = await runHygiene({ db: env.db, lastUse: async (k) => (k === 'discovery.home_tab' ? now : null), now: () => now });
    expect(r.reactivated).toEqual(['discovery.home_tab']);
    expect(await stateOf('discovery.home_tab')).toBe('active');
  });
});
