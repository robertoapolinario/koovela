import { describe, expect, it } from 'vitest';
import { dispatchStaffNotification, type StaffTransport } from './staff.ts';
import { runOwnerDailyDigest } from './owner-digest.ts';

describe('staff notifications and owner daily digest (T042)', () => {
  it('delivers to professional, reception and manager and broadcasts SSE', async () => {
    const pushes: Array<{ userId: string; title: string }> = [];
    const sses: Array<{ tenantId: string; branchId: string; kind: string }> = [];

    const transport: StaffTransport = {
      async sendPush(userId, _token, payload) {
        pushes.push({ userId, title: payload.title });
      },
      async publishSse(tenantId, branchId, event) {
        sses.push({ tenantId, branchId, kind: event.kind });
      },
    };

    const result = await dispatchStaffNotification(
      {
        tenantId: 't1',
        branchId: 'b1',
        appointmentId: 'apt-1',
        kind: 'appointment.created',
        title: 'Novo agendamento',
        body: 'Cliente agendou para 14h',
        targets: [
          { userId: 'pro-1', role: 'professional', pushToken: 'tok-pro' },
          { userId: 'rec-1', role: 'reception', pushToken: 'tok-rec' },
          { userId: 'mgr-1', role: 'manager', pushToken: 'tok-mgr' },
        ],
      },
      transport,
    );

    expect(result.pushSentTo).toEqual(['pro-1', 'rec-1', 'mgr-1']);
    expect(result.sseBroadcasted).toBe(true);
    expect(pushes).toHaveLength(3);
    expect(sses).toEqual([{ tenantId: 't1', branchId: 'b1', kind: 'appointment.created' }]);
  });

  it('never allows security alerts to be muted (REQ-NOT-043)', async () => {
    const pushes: string[] = [];
    const transport: StaffTransport = {
      async sendPush(userId) {
        pushes.push(userId);
      },
      async publishSse() {},
    };

    await dispatchStaffNotification(
      {
        tenantId: 't1',
        branchId: 'b1',
        kind: 'security.alert',
        title: 'Alerta de segurança',
        body: 'Novo acesso detectado',
        targets: [
          {
            userId: 'mgr-1',
            role: 'manager',
            pushToken: 'tok-mgr',
            mutedKinds: ['security.alert', 'appointment.created'],
          },
        ],
      },
      transport,
    );

    expect(pushes).toEqual(['mgr-1']);
  });

  it('sends owner daily digest only when owner_daily_digest is enabled and at branch local hour', async () => {
    const sent: Array<{ to: string; subject: string }> = [];
    // 23:00 UTC == 20:00 America/Sao_Paulo
    const now = new Date('2026-12-14T23:00:00Z');

    const res = await runOwnerDailyDigest(
      [
        {
          tenantId: 't1',
          branchId: 'b-enabled',
          branchName: 'Unidade Centro',
          timezone: 'America/Sao_Paulo',
          ownerEmail: 'dono@koovela.com',
          ownerDailyDigest: true,
        },
        {
          tenantId: 't1',
          branchId: 'b-disabled',
          branchName: 'Unidade Sul',
          timezone: 'America/Sao_Paulo',
          ownerEmail: 'dono@koovela.com',
          ownerDailyDigest: false,
        },
      ],
      async () => ({
        appointmentsCount: 12,
        cancelledCount: 1,
        noShowCount: 0,
        revenueCents: 150000n,
      }),
      {
        async sendDigestEmail(to, subject) {
          sent.push({ to, subject });
        },
      },
      now,
    );

    expect(res.sentBranchIds).toEqual(['b-enabled']);
    expect(res.skippedBranchIds).toEqual(['b-disabled']);
    expect(sent).toEqual([{ to: 'dono@koovela.com', subject: 'Resumo diário — Unidade Centro' }]);
  });
});
