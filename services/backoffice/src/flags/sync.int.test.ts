import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FlagSnapshot } from '@koovela/platform-flags';
import { startBackoffice, type BackofficeEnv } from '../__tests__/backoffice-env.ts';
import { syncDefinitions } from './sync.ts';

// T035 — chave nova entra desligada (release) ou no valor seguro (interruptor); chave que saiu do código
// vira `removed` e não volta; o snapshot vai para o Redis (data-model.md `backoffice_feature_flag.state`).
let env: BackofficeEnv;
const written: FlagSnapshot[] = [];
const snapshots = { write: async (s: FlagSnapshot) => void written.push(s) };
beforeAll(async () => {
  env = await startBackoffice();
}, 180_000);
afterAll(async () => env?.stop());

describe('sincronização da definição', () => {
  it('flag nova: release desligada; interruptor no valor seguro; snapshot publicado', async () => {
    const r = await syncDefinitions(env.db, snapshots, 'production');
    expect(r.added.sort()).toEqual(['catalog.enabled', 'discovery.home_tab', 'engagement.care_notes', 'engagement.reviews', 'notification.enabled', 'notification.whatsapp', 'payments.checkout_kill', 'payments.enabled', 'platform.example_banner', 'scheduling.appointments', 'scheduling.engine', 'scheduling.idle', 'scheduling.policy', 'scheduling.series', 'scheduling.waitlist', 'tenancy.business_onboarding', 'workforce.enabled']);
    const s = written.at(-1) as FlagSnapshot;
    expect(s.flags['platform.example_banner']).toMatchObject({ type: 'release', client: true, state: 'active', config: { default: false } });
    expect(s.flags['payments.checkout_kill']).toMatchObject({ type: 'kill_switch', config: { default: true } });
    const versions = await env.db.selectFrom('backoffice_feature_flag_version').select(['flag_key', 'environment']).where('flag_key', '=', 'platform.example_banner').execute();
    expect(versions.map((v) => v.environment).sort()).toEqual(['dev', 'production']);
  });

  it('rodar de novo não muda nada; chave fora do código vira removed e não volta', async () => {
    await env.db.insertInto('backoffice_feature_flag').values({ flag_key: 'old.flag', type: 'release', description: 'flag antiga sem código', owner: 'sre', safe_value: false, client: false, remove_by: '2026-01-01', state: 'active', version: 1, last_evaluated_at: null }).execute();
    const r = await syncDefinitions(env.db, snapshots, 'production');
    expect(r).toEqual({ added: [], removed: ['old.flag'] });
    expect((await syncDefinitions(env.db, snapshots, 'production')).removed).toEqual([]);
    const old = await env.db.selectFrom('backoffice_feature_flag').select('state').where('flag_key', '=', 'old.flag').executeTakeFirstOrThrow();
    expect(old.state).toBe('removed');
    expect((written.at(-1) as FlagSnapshot).flags['old.flag']?.state).toBe('removed');
  });
});
