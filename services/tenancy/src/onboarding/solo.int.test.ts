import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startBusinessEnv, type BusinessEnv } from '../__tests__/business-env.ts';
import { provisionWithRetry } from '../provisioning/provision.ts';
import { completeOnboarding, progressFor, startOnboarding, type OnboardingDeps } from './orchestrator.ts';

// T020 — caminho solo: provisionamento idempotente, filial única em silêncio, Proprietária e Colaboradora
// pelo contrato do identity, reaproveitando a conta, evento `tenancy.client.onboarded.v1` e progresso
// retomado em outro aparelho (data-model.md `tenancy_onboarding_progress.steps`; REQ-NEG-010/011/013/014).
let env: BusinessEnv;
const granted: { tenantId: string; accountId: string; roles: readonly string[] }[] = [];
let deps: OnboardingDeps;
beforeAll(async () => {
  env = await startBusinessEnv();
  deps = { spaces: env.spaces, crypto: env.crypto, geocoder: env.geocoder, grantOwner: async (i) => (granted.push(i), { person_id: newId(), roles: [...i.roles].sort() }) };
}, 300_000);
afterAll(async () => env?.stop());

async function provisioned(tenantId: string) {
  const req = await env.spaces.platform.selectFrom('tenancy_provisioning_request').select('request_id').where('tenant_id', '=', uuidToBin(tenantId)).executeTakeFirstOrThrow();
  const { binToUuid } = await import('@koovela/platform-tenancy');
  expect(await provisionWithRetry({ db: env.spaces.platform, migrator: env.admin, baselines: env.baselines, backoffMs: 10 }, binToUuid(req.request_id))).toBe('succeeded');
}

describe('onboarding do autônomo', () => {
  const account = newId();
  const corr = newId();
  const location = { cep: '01310100', street: 'Avenida Paulista', number: '1000', complement: 'Sala 4', neighborhood: 'Bela Vista', city: 'São Paulo', state: 'SP', visibility: 'neighborhood' as const };

  it('começa em "preparando sua conta", com o slug reservado e o provisionamento pedido uma vez', async () => {
    const p = await startOnboarding(deps, { accountId: account, correlationId: corr }, 'idem-solo-0001', { path: 'solo', businessName: 'Marina Manicure', verticalCode: 'nails', soloLocation: location });
    expect(p).toMatchObject({ tenant_state: 'provisioning', path: 'solo', continues_in_background: false });
    // A mesma chave devolve o mesmo pedido (outro aparelho, clique repetido).
    const again = await startOnboarding(deps, { accountId: account, correlationId: newId() }, 'idem-solo-0001', { path: 'solo', businessName: 'Marina Manicure', verticalCode: 'nails' });
    expect(again.tenant_id).toBe(p.tenant_id);
    expect(await env.spaces.platform.selectFrom('tenancy_provisioning_request').select('request_id').where('tenant_id', '=', uuidToBin(p.tenant_id)).execute()).toHaveLength(1);
    expect(await env.spaces.platform.selectFrom('tenancy_slug_registry').select(['state']).where('slug', '=', 'marina-manicure').executeTakeFirstOrThrow()).toEqual({ state: 'reserved' });
  });

  it('tenant ativo: Proprietária e Colaboradora, negócio, filial única ativa, evento e progresso', async () => {
    const p = await progressFor({ spaces: env.spaces }, account);
    await provisioned(p.tenant_id);
    expect(await completeOnboarding(deps, p.tenant_id, corr)).toBe('completed');
    expect(granted).toEqual([{ tenantId: p.tenant_id, accountId: account, roles: ['owner', 'professional'] }]);
    const t = env.spaces.tenant(p.tenant_id);
    const biz = await t.selectFrom('tenancy_business').selectAll().executeTakeFirstOrThrow();
    expect(biz).toMatchObject({ name: 'Marina Manicure', slug: 'marina-manicure', state: 'draft', price_display: 'public' });
    const branches = await t.selectFrom('tenancy_branch').selectAll().execute();
    expect(branches).toHaveLength(1);
    expect(branches[0]).toMatchObject({ state: 'active', timezone: 'America/Sao_Paulo', address_visibility: 'neighborhood', neighborhood: 'Bela Vista' });
    expect(branches[0]?.address).not.toContain('Paulista');
    // Envio mínimo: "só o bairro" sem número na consulta (REQ-NEG-051).
    expect(env.geocoder.calls.at(-1)).toEqual({ visibility: 'neighborhood', number: '1000' });
    const events = (await t.selectFrom('tenancy_outbox').select(['event_type', 'payload']).execute()).map((e) => e.event_type);
    expect(events).toContain('tenancy.client.onboarded.v1');
    const onboarded = (await t.selectFrom('tenancy_outbox').select('payload').where('event_type', '=', 'tenancy.client.onboarded.v1').executeTakeFirstOrThrow()).payload;
    const data = (typeof onboarded === 'string' ? JSON.parse(onboarded) : onboarded).data as Record<string, unknown>;
    expect(data).toMatchObject({ path: 'solo', owner_account_id: account, branch_id: expect.any(String), vertical_code: 'nails' });
    expect(JSON.stringify(data)).not.toMatch(/Paulista|1000|01310100/);
    // Progresso retomado de qualquer aparelho: o mesmo, pela conta.
    const done = await progressFor({ spaces: env.spaces }, account);
    expect(done).toMatchObject({ tenant_state: 'active', path: 'solo', current_step: 'services' });
    expect(done.steps).toMatchObject({ account: 'done', business: 'done', branches: 'done', services: 'pending', hours_team: 'pending', payee_kyc_nfse: 'optional' });
    // Repetir não duplica nada.
    expect(await completeOnboarding(deps, p.tenant_id, corr)).toBe('ignored');
    expect(await t.selectFrom('tenancy_business').select('business_id').execute()).toHaveLength(1);
  });

  it('pessoa que já é Colaboradora em outro tenant usa a mesma conta (o identity só acrescenta o vínculo)', async () => {
    const p = await startOnboarding(deps, { accountId: account, correlationId: newId() }, 'idem-solo-0002', { path: 'network', businessName: 'Marina Rede', verticalCode: 'hair_salon' });
    await provisioned(p.tenant_id);
    await completeOnboarding(deps, p.tenant_id, newId());
    expect(granted.at(-1)).toEqual({ tenantId: p.tenant_id, accountId: account, roles: ['owner'] });
    expect(await env.spaces.tenant(p.tenant_id).selectFrom('tenancy_branch').select('branch_id').execute()).toHaveLength(0);
  });

  it('vertical das fases 2 e 3 não abre na v1.0', async () => {
    await expect(startOnboarding(deps, { accountId: newId(), correlationId: newId() }, 'idem-solo-0003', { path: 'solo', businessName: 'Pet', verticalCode: 'pet_grooming' })).rejects.toMatchObject({ code: 'tenancy.vertical_unavailable' });
  });
});
