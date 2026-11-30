import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isEnvelope } from '@koovela/platform-crypto';
import { uuidToBin } from '@koovela/platform-tenancy';
import { PII_COLUMNS } from '../db.ts';
import { startBusinessEnv, ownerOf, type BusinessEnv } from './business-env.ts';
import { createBusiness } from '../business/business.ts';
import { createBranch } from '../branches/branches.ts';
import { upsertProfile } from '../client-profile/profile.ts';
import { acceptTerms, publishTermsDocument } from '../client-profile/terms.ts';
import { completeOnboarding, startOnboarding } from '../onboarding/orchestrator.ts';
import { provisionWithRetry } from '../provisioning/provision.ts';

// T067 — colunas 🔒 do `tenancy` (data-model.md) sempre cifradas, e nenhum evento ou registro de
// auditoria leva endereço, telefone, documento, IP ou aparelho (CONST IV; REQ-NEG-060/061).
let env: BusinessEnv;
let tenant: string;
const SECRETS = { cpf: '52998224725', phone: '11987654321', street: 'Rua Sigilosa', number: '777', complement: 'Bloco Secreto', ip: '198.51.100.77', device: 'Navegador-Secreto/9' };
beforeAll(async () => {
  env = await startBusinessEnv();
  tenant = await env.provision();
  await env.spaces.tenant(tenant).insertInto('tenancy_client_profile').values({ tenant_id: uuidToBin(tenant), person_type: null, document: null, document_hmac: null, legal_name: null, trade_name: null, fiscal_address: null, onboarding_path: 'network', acquisition_ref: null }).execute();
}, 300_000);
afterAll(async () => env?.stop());

describe('dado pessoal no tenancy', () => {
  it('🔒 cifrado no banco; nada disso em evento, trilha ou registro de onboarding', async () => {
    const c = ownerOf(tenant, { ip: SECRETS.ip, device: SECRETS.device });
    const deps = { platform: env.spaces.platform, tenant: env.spaces.tenant(tenant), crypto: env.crypto, geocoder: env.geocoder };
    await upsertProfile(deps, c, { personType: 'individual', document: SECRETS.cpf, legalName: 'Ana', fiscalAddress: { street: SECRETS.street, number: SECRETS.number } });
    const b = await createBusiness(deps, c, { name: 'Sigilo Bela', verticalCode: 'nails' });
    await createBranch(deps, c, { businessId: b.business_id, name: 'Centro', contactPhone: SECRETS.phone, address: { cep: '01310100', street: SECRETS.street, number: SECRETS.number, complement: SECRETS.complement, city: 'São Paulo', state: 'SP' } });
    await publishTermsDocument(env.spaces.platform, { documentType: 'terms', version: 'p1', url: 'https://koovela.com/termos', sha256: '1'.repeat(64), effectiveAt: new Date(Date.now() - 1000) });
    await acceptTerms(deps, c, { documentType: 'terms', version: 'p1', sha256: '1'.repeat(64) });
    // Onboarding com endereço: o pedido guarda cifrado e apaga ao terminar.
    const p = await startOnboarding({ ...deps, spaces: env.spaces, grantOwner: async () => ({ person_id: c.accountId, roles: ['owner', 'professional'] }) }, { accountId: c.accountId, correlationId: c.correlationId }, 'idem-pii-000001', { path: 'solo', businessName: 'Sigilo Solo', verticalCode: 'nails', soloLocation: { cep: '01310100', street: SECRETS.street, number: SECRETS.number, complement: SECRETS.complement } });
    const staged = await env.spaces.platform.selectFrom('tenancy_onboarding').select('solo_location').executeTakeFirstOrThrow();
    expect(isEnvelope(staged.solo_location)).toBe(true);
    const req = await env.spaces.platform.selectFrom('tenancy_provisioning_request').select('request_id').where('tenant_id', '=', uuidToBin(p.tenant_id)).executeTakeFirstOrThrow();
    const { binToUuid } = await import('@koovela/platform-tenancy');
    await provisionWithRetry({ db: env.spaces.platform, migrator: env.admin, baselines: env.baselines, backoffMs: 10 }, binToUuid(req.request_id));
    await completeOnboarding({ spaces: env.spaces, crypto: env.crypto, geocoder: env.geocoder, grantOwner: async () => ({ person_id: c.accountId, roles: ['owner'] }) }, p.tenant_id, c.correlationId);
    expect((await env.spaces.platform.selectFrom('tenancy_onboarding').select('solo_location').where('tenant_id', '=', uuidToBin(p.tenant_id)).executeTakeFirstOrThrow()).solo_location).toBeNull();

    for (const [table, cols] of Object.entries(PII_COLUMNS)) {
      if (table === 'tenancy_onboarding') continue;
      const rows = (await env.spaces.tenant(tenant).selectFrom(table as 'tenancy_branch').selectAll().execute()) as unknown as Record<string, unknown>[];
      for (const r of rows) for (const col of cols) if (r[col] !== null) expect(isEnvelope(r[col]), `${table}.${col}`).toBe(true);
    }
    const dump = JSON.stringify([
      ...(await env.spaces.tenant(tenant).selectFrom('tenancy_outbox').select(['payload']).execute()),
      ...(await env.spaces.tenant(p.tenant_id).selectFrom('tenancy_outbox').select(['payload']).execute()),
      ...(await env.spaces.platform.selectFrom('tenancy_outbox').select(['payload']).execute()),
    ]);
    for (const s of [SECRETS.cpf, SECRETS.phone, SECRETS.street, SECRETS.complement, SECRETS.device]) expect(dump).not.toContain(s);
  });
});
