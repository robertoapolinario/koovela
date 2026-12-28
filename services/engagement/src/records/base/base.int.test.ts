import Fastify from 'fastify';
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { readAuditOutbox } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { startEngagementEnv } from '../../__tests__/engagement-env.ts';
import { engagementPlugin } from '../../plugin.ts';
import { hashFullPhone } from '../record/record.ts';

const GW_TOKEN = 'gw-test-token-base-020';

function headers(tenantId: string, accountId: string, role: string, opts?: { authTime?: number; branchScope?: string }) {
  return {
    [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
    [ACTOR_HEADER]: encodeActor({
      kind: 'staff',
      subject_id: accountId,
      tenant_id: tenantId,
      session_id: newId(),
      auth_time: opts?.authTime ?? Math.floor(Date.now() / 1000),
    }),
    [TENANT_HEADER]: tenantId,
    [ROLES_HEADER]: role,
    ...(opts?.branchScope ? { [BRANCH_SCOPE_HEADER]: opts.branchScope } : {}),
  };
}

describe('US6 base e exportação de consumidores (T035; REQ-ANO-044/045, SC-007)', () => {
  it('busca por prefixo de nome e hash de celular (nunca anotação); gerente restrito à filial; exportação só proprietário com reauth recente', async () => {
    const env = await startEngagementEnv();
    const spaces = env.openSpaces();
    const now = new Date('2026-08-10T12:00:00.000Z');
    const nowSec = Math.floor(now.getTime() / 1000);
    const tenantA = await env.provision();
    const tenantB = await env.provision();
    const bizA = newId();
    const bizB = newId();
    const branch1 = newId();
    const branch2 = newId();
    const c1 = newId();
    const c2 = newId();

    const app = Fastify({ genReqId: () => newId() });
    await app.register(engagementPlugin, {
      spaces,
      gatewayToken: GW_TOKEN,
      serviceToken: 'svc-test-token',
      careNotesEnabled: () => true,
      now: () => now,
      ports: {
        consumer: async () => ({ name: 'Mariana Costa', pre_registered: false }),
        businesses: async (tid) =>
          tid === tenantA ? [{ business_id: bizA, name: 'Studio A', health_restrictions: false }] : [{ business_id: bizB, name: 'Studio B', health_restrictions: false }],
      },
    });

    try {
      const tdbA = spaces.tenant(tenantA);
      const schemaA = `t_${tenantA.replace(/-/g, '')}`;

      await tdbA
        .insertInto('engagement_records_profile')
        .values([
          {
            business_id: uuidToBin(bizA),
            consumer_id: uuidToBin(c1),
            display_name: 'Mariana Costa',
            display_name_norm: 'mariana costa',
            phone_masked: '****-5555',
            phone_hash: hashFullPhone('11988885555'),
            preferred_name: 'Mari',
            preferred_professional_id: null,
            operational_note: null,
            tags: null,
            updated_at: now,
          },
          {
            business_id: uuidToBin(bizA),
            consumer_id: uuidToBin(c2),
            display_name: 'João Silva',
            display_name_norm: 'joao silva',
            phone_masked: '****-7777',
            phone_hash: hashFullPhone('11977777777'),
            preferred_name: null,
            preferred_professional_id: null,
            operational_note: null,
            tags: null,
            updated_at: now,
          },
        ])
        .execute();

      await tdbA
        .insertInto('engagement_records_summary')
        .values([
          {
            business_id: uuidToBin(bizA),
            branch_id: uuidToBin(branch1),
            consumer_id: uuidToBin(c1),
            last_visit_at: now,
            last_visit_any_branch_at: now,
            visits_12m: 3,
            spend_12m_cents: 20000n,
            no_shows_12m: 0,
            active_series: 0,
            package_balances: 0,
            reviews_count: 1,
            has_active_alert: true,
            updated_at: now,
          },
          {
            business_id: uuidToBin(bizA),
            branch_id: uuidToBin(branch2),
            consumer_id: uuidToBin(c2),
            last_visit_at: now,
            last_visit_any_branch_at: now,
            visits_12m: 1,
            spend_12m_cents: 5000n,
            no_shows_12m: 0,
            active_series: 0,
            package_balances: 0,
            reviews_count: 0,
            has_active_alert: false,
            updated_at: now,
          },
        ])
        .execute();

      // Busca por prefixo de nome
      const byName = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers?business_id=${bizA}&q=mari`,
        headers: headers(tenantA, newId(), 'owner'),
      });
      expect(byName.statusCode).toBe(200);
      expect(byName.json().items.map((i: { consumer_id: string }) => i.consumer_id)).toEqual([c1]);

      // Busca por celular completo via hash
      const byPhone = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers?business_id=${bizA}&q=11977777777`,
        headers: headers(tenantA, newId(), 'owner'),
      });
      expect(byPhone.statusCode).toBe(200);
      expect(byPhone.json().items.map((i: { consumer_id: string }) => i.consumer_id)).toEqual([c2]);

      // Busca por texto de anotação/alerta nunca retorna resultado
      const byNote = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers?business_id=${bizA}&q=alergia`,
        headers: headers(tenantA, newId(), 'owner'),
      });
      expect(byNote.statusCode).toBe(200);
      expect(byNote.json().items).toEqual([]);

      // Gerente vê apenas a própria filial (branch1 -> só c1)
      const mgrList = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers?business_id=${bizA}`,
        headers: headers(tenantA, newId(), 'manager', { branchScope: branch1 }),
      });
      expect(mgrList.statusCode).toBe(200);
      expect(mgrList.json().items.map((i: { consumer_id: string }) => i.consumer_id)).toEqual([c1]);

      // Gerente é negado na exportação (403)
      const mgrExp = await app.inject({
        method: 'POST',
        url: '/v1/tenant/consumers/export',
        headers: headers(tenantA, newId(), 'manager', { authTime: nowSec }),
        payload: { business_id: bizA },
      });
      expect(mgrExp.statusCode).toBe(403);

      // Proprietário sem reautenticação recente -> 401 auth.reauth_required
      const staleExp = await app.inject({
        method: 'POST',
        url: '/v1/tenant/consumers/export',
        headers: headers(tenantA, newId(), 'owner', { authTime: nowSec - 600 }),
        payload: { business_id: bizA },
      });
      expect(staleExp.statusCode).toBe(401);
      expect(staleExp.json().code).toBe('auth.reauth_required');

      // Proprietário com reautenticação recente -> exporta CSV sem anotações nem alertas
      const okExp = await app.inject({
        method: 'POST',
        url: '/v1/tenant/consumers/export',
        headers: headers(tenantA, newId(), 'owner', { authTime: nowSec }),
        payload: { business_id: bizA },
      });
      expect(okExp.statusCode).toBe(200);
      expect(okExp.json().row_count).toBe(2);
      const csv = okExp.json().csv as string;
      expect(csv).toContain('Mariana Costa');
      expect(csv).toContain('João Silva');
      expect(csv).not.toContain('alert');
      expect(csv).not.toContain('note');

      // Auditoria e evento outbox gravados
      const audits = await readAuditOutbox(tdbA as never, 'engagement');
      expect(audits.some((a) => a.action === 'consumer_base.export')).toBe(true);
      const outbox = await sql<{ event_type: string }>`
        SELECT event_type FROM ${sql.id(schemaA)}.engagement_outbox
        WHERE event_type = 'engagement.customer_base.exported.v1'
      `.execute(env.root);
      expect(outbox.rows).toHaveLength(1);

      // Outro negócio (tenantB) não vê consumidores de tenantA
      const otherList = await app.inject({
        method: 'GET',
        url: `/v1/tenant/consumers?business_id=${bizB}`,
        headers: headers(tenantB, newId(), 'owner'),
      });
      expect(otherList.statusCode).toBe(200);
      expect(otherList.json().items).toEqual([]);
    } finally {
      await app.close();
      await env.stop();
    }
  }, 180_000);
});
