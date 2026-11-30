import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { startBusinessEnv, ownerOf, type BusinessEnv } from '../__tests__/business-env.ts';
import { createBusiness, effectiveDeposit, publishBusiness, updateBusiness } from '../business/business.ts';
import { setDepositRange } from '../business/health-deposit.ts';
import { markFromEvent, markTerms } from '../business/readiness.ts';
import { setOpeningHours } from '../hours/hours.ts';
import { changeBranchState, cloneBranch, createBranch, listBranches, updateBranch } from './branches.ts';

// T030 — clonagem, encerramento seguro, categoria única, Gerente só na própria filial, Recepção só lê
// (data-model.md `tenancy_branch.cloned_from_branch_id`; REQ-NEG-005/021/023/070).
let env: BusinessEnv;
let tenant: string;
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
}, 300_000);
afterAll(async () => env?.stop());

const deps = (future = 0) => ({ platform: env.spaces.platform, tenant: env.spaces.tenant(tenant), crypto: env.crypto, geocoder: env.geocoder, futureAppointments: async () => future });
const address = { cep: '04538133', street: 'Rua Funchal', number: '200', neighborhood: 'Vila Olímpia', city: 'São Paulo', state: 'SP' };

describe('filiais', () => {
  it('clonar copia horário, exceções futuras e exibição; nunca endereço, telefone ou equipe; nasce em rascunho', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Rede Bela', verticalCode: 'hair_salon' });
    const src = await createBranch(deps(), owner, { businessId: b.business_id, name: 'Moema', address, contactPhone: '11987654321', slug: 'moema', accessibility: ['elevator'] });
    await setOpeningHours({ tenant: env.spaces.tenant(tenant) }, owner, src.branch_id, { timezone: 'America/Sao_Paulo', weekly: [{ weekday: 1, intervals: [{ start: '09:00', end: '12:00' }, { start: '13:00', end: '18:00' }] }], exceptions: [{ date: '2099-12-31', kind: 'closed', intervals: [], source: 'manual' }] });
    const clone = await cloneBranch(deps(), owner, src.branch_id, { name: 'Pinheiros' });
    expect(clone).toMatchObject({ state: 'draft', cloned_from_branch_id: src.branch_id, address_display: null, contact_phone: null, slug: null, accessibility: ['elevator'] });
    const hours = await env.spaces.tenant(tenant).selectFrom('tenancy_opening_hours').select('weekday').where('branch_id', '=', uuidToBin(clone.branch_id)).execute();
    expect(hours).toHaveLength(2);
    const ex = await env.spaces.tenant(tenant).selectFrom('tenancy_hours_exception').select('date').where('branch_id', '=', uuidToBin(clone.branch_id)).where('source', '=', 'manual').execute();
    expect(ex).toHaveLength(1);
    const events = (await env.spaces.tenant(tenant).selectFrom('tenancy_outbox').select('event_type').execute()).map((e) => e.event_type);
    expect(events).toContain('tenancy.branch.cloned.v1');
  });

  it('encerrar com agendamentos futuros é recusado; encerrar a última filial ativa despublica o negócio', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Barbearia Única', verticalCode: 'barbershop' });
    const br = await createBranch(deps(), owner, { businessId: b.business_id, name: 'Centro', address });
    await changeBranchState(deps(), owner, br.branch_id, 'active');
    await markTerms(env.spaces.tenant(tenant), true);
    await markFromEvent(env.spaces.tenant(tenant), 'catalog.service.published.v1', b.business_id);
    await markFromEvent(env.spaces.tenant(tenant), 'workforce.professional.availability_set.v1', b.business_id);
    await publishBusiness(deps(), owner, b.business_id);
    await expect(changeBranchState(deps(3), owner, br.branch_id, 'closed')).rejects.toMatchObject({ code: 'tenancy.branch_has_future_appointments', status: 409 });
    await changeBranchState(deps(0), owner, br.branch_id, 'closed');
    const biz = await env.spaces.tenant(tenant).selectFrom('tenancy_business').select('state').where('business_id', '=', uuidToBin(b.business_id)).executeTakeFirstOrThrow();
    expect(biz.state).toBe('unpublished');
    await expect(changeBranchState(deps(), owner, br.branch_id, 'active')).rejects.toMatchObject({ code: 'tenancy.invalid_transition' });
  });

  it('Gerente edita só o contato da própria filial; outra filial é "não encontrada"; Recepção só lê', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Rede Escopo', verticalCode: 'nails' });
    const x = await createBranch(deps(), owner, { businessId: b.business_id, name: 'X', address });
    const y = await createBranch(deps(), owner, { businessId: b.business_id, name: 'Y', address });
    const manager = ownerOf(tenant, { roles: ['manager'], branchScope: [x.branch_id] });
    expect((await updateBranch(deps(), manager, x.branch_id, { contactPhone: '11911112222' })).contact_phone).toBe('11911112222');
    await expect(updateBranch(deps(), manager, x.branch_id, { name: 'Renomeada' })).rejects.toMatchObject({ status: 403 });
    await expect(updateBranch(deps(), manager, y.branch_id, { contactPhone: '11911112222' })).rejects.toMatchObject({ status: 404 });
    expect((await listBranches(deps(), manager, b.business_id)).map((r) => r.branch_id)).toEqual([x.branch_id]);
    const reception = ownerOf(tenant, { roles: ['receptionist'], branchScope: [x.branch_id] });
    expect(await listBranches(deps(), reception, b.business_id)).toHaveLength(1);
    expect((await listBranches(deps(), reception, b.business_id))[0]?.contact_phone).toBeNull();
    await expect(updateBranch(deps(), reception, x.branch_id, { contactPhone: '11900000000' })).rejects.toMatchObject({ status: 403 });
  });

  it('slug de filial é único no negócio', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Rede Slug', verticalCode: 'nails' });
    await createBranch(deps(), owner, { businessId: b.business_id, name: 'A', slug: 'centro' });
    await expect(createBranch(deps(), owner, { businessId: b.business_id, name: 'B', slug: 'centro' })).rejects.toMatchObject({ code: 'tenancy.branch_slug_taken', status: 409 });
  });

  it('endereço oculto usa centróide no geo_point do negócio; sinal de saúde bloqueia support_session e inativa fora da faixa', async () => {
    const owner = ownerOf(tenant);
    const b = await createBusiness(deps(), owner, { name: 'Clínica Saúde', verticalCode: 'dentistry' });
    const br = await createBranch(deps(), owner, { businessId: b.business_id, name: 'Matriz', address: { ...address, visibility: 'neighborhood' } });
    await updateBranch(deps(), owner, br.branch_id, { address: { ...address, number: '999', visibility: 'neighborhood' } });
    const [rowBr, rowBiz] = await Promise.all([
      env.spaces.tenant(tenant).selectFrom('tenancy_branch').select(['public_geo_lat', 'public_geo_lng']).where('branch_id', '=', uuidToBin(br.branch_id)).executeTakeFirstOrThrow(),
      env.spaces.tenant(tenant).selectFrom('tenancy_business').select(['geo_lat', 'geo_lng']).where('business_id', '=', uuidToBin(b.business_id)).executeTakeFirstOrThrow(),
    ]);
    expect(Number(rowBiz.geo_lat)).toBeCloseTo(Number(rowBr.public_geo_lat), 5);
    expect(Number(rowBiz.geo_lng)).toBeCloseTo(Number(rowBr.public_geo_lng), 5);

    await setDepositRange(env.spaces.platform, { accountId: newId(), profile: 'sre', ip: '10.0.0.1', requestId: newId(), correlationId: newId() }, { minCents: 1000n, maxCents: 5000n, justification: 'Faixa inicial de teste' });
    const support = ownerOf(tenant, { roles: ['support'], supportSessionId: newId() });
    await expect(updateBusiness(deps(), support, b.business_id, { healthDepositCents: 2000n })).rejects.toMatchObject({ status: 403 });
    await expect(updateBusiness(deps(), owner, b.business_id, { healthDepositCents: 0n })).rejects.toMatchObject({ code: 'tenancy.deposit_out_of_range' });
    await updateBusiness(deps(), owner, b.business_id, { healthDepositCents: 2000n });
    expect(await effectiveDeposit(env.spaces.platform, 2000n)).toEqual({ amount_cents: 2000n, currency: 'BRL' });
    await setDepositRange(env.spaces.platform, { accountId: newId(), profile: 'sre', ip: '10.0.0.1', requestId: newId(), correlationId: newId() }, { minCents: 3000n, maxCents: 6000n, justification: 'Faixa reajustada em teste' });
    expect(await effectiveDeposit(env.spaces.platform, 2000n)).toBeNull();
  });
});
