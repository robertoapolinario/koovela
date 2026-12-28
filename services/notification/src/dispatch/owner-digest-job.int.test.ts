import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ROLES_HEADER, TENANT_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { actorHeaders, GW_TOKEN, startNotificationEnv, type NotificationEnv } from '../__tests__/notification-env.ts';
import type { DeliverDeps } from './deliver-types.ts';
import { runOwnerDailyDigestForTenants } from './owner-digest-job.ts';
import { domainModule } from '../index.ts';
import { notificationPlugin } from '../plugin.ts';
import { loadSettings } from '../settings.ts';

let env: NotificationEnv;

beforeAll(async () => {
  env = await startNotificationEnv();
});
afterAll(async () => env?.stop());

describe('notification — resumo diário real ao Proprietário (011 REQ-NOT-052)', () => {
  it('domainModule.jobs registra owner-daily-digest com as dependências reais do worker', () => {
    const job = (domainModule.jobs ?? []).find((j) => j.name === 'owner-daily-digest');
    expect(job).toBeDefined();
    expect(job?.everyMs).toBe(3_600_000);
  });

  it('PUT /v1/tenant/notification-settings persiste owner_daily_digest e o job envia uma vez por dia no fuso da filial', async () => {
    const tenantId = await env.provision();
    const spaces = env.openSpaces();
    const branchId = newId();
    const businessId = newId();
    const app = Fastify({ logger: false });
    await app.register(notificationPlugin, { spaces, gatewayToken: GW_TOKEN });

    try {
      // 1. Grava owner_daily_digest = true via rota HTTP real
      const saveRes = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/notification-settings',
        headers: {
          ...actorHeaders('staff', newId()),
          [TENANT_HEADER]: tenantId,
          [ROLES_HEADER]: 'owner',
        },
        payload: {
          reminders_minutes_before: [1440],
          quiet_hours: { start: '21:00', end: '08:00' },
          owner_daily_digest: true,
        },
      });
      expect(saveRes.statusCode).toBe(200);
      expect(saveRes.json()).toMatchObject({ settings: { owner_daily_digest: true } });

      const loaded = await loadSettings(spaces.tenant(tenantId));
      expect(loaded.ownerDailyDigest).toBe(true);

      // 2. Insere 2 atendimentos no dia 2026-12-28 (1 confirmado + 1 cancelado)
      const tdb = spaces.tenant(tenantId);
      for (const state of ['CONFIRMADO', 'CANCELADO_CLIENTE'] as const) {
        await tdb
          .insertInto('notification_appointment_ref')
          .values({
            appointment_id: uuidToBin(newId()),
            consumer_id: uuidToBin(newId()),
            business_id: uuidToBin(businessId),
            branch_id: uuidToBin(branchId),
            item_kind: 'service',
            item_id: uuidToBin(newId()),
            start_at: new Date('2026-12-28T15:00:00.000Z'),
            timezone: 'America/Sao_Paulo',
            state,
            last_event_at: new Date('2026-12-28T12:00:00.000Z'),
          })
          .execute();
      }

      const sendEmail = vi.fn(async () => ({ id: 'em-1' }));
      const makeDeps = (now: Date): DeliverDeps => ({
        spaces,
        ports: {
          contact: async () => null,
          businesses: async () => [
            {
              business_id: businessId,
              health_restrictions: false,
              branches: [{ branch_id: branchId, name: 'Matriz SP', timezone: 'America/Sao_Paulo' }],
            },
          ],
          itemName: async () => null,
          appointmentState: async () => null,
        },
        staff: {
          recipients: async () => [{ person_id: newId(), role: 'owner', name: 'Dono', email: 'dono@matriz.test' }],
        },
        senders: { email: { name: 'email-teste', send: sendEmail } },
        links: { manage: 'https://a.test', series: 'https://a.test/s' },
        now: () => now,
      });

      // Hora errada (19:00 BRT = 22:00 UTC) -> não envia
      expect(await runOwnerDailyDigestForTenants(makeDeps(new Date('2026-12-28T22:00:00.000Z')), [tenantId])).toBe(0);
      expect(sendEmail).toHaveBeenCalledTimes(0);

      // Hora certa (20:00 BRT = 23:00 UTC) -> envia 1 e-mail com contagens reais do dia
      expect(await runOwnerDailyDigestForTenants(makeDeps(new Date('2026-12-28T23:00:00.000Z')), [tenantId])).toBe(1);
      expect(sendEmail).toHaveBeenCalledTimes(1);
      expect(sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'dono@matriz.test',
          subject: 'Resumo diário — Matriz SP',
          text: expect.stringContaining('Atendimentos: 2'),
        }),
      );

      // Segunda rodada na mesma hora/dia (20:30 BRT) -> não repete o envio
      await runOwnerDailyDigestForTenants(makeDeps(new Date('2026-12-28T23:30:00.000Z')), [tenantId]);
      expect(sendEmail).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });
});
