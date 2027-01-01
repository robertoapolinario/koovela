export type StaffNotificationKind =
  | 'appointment.created'
  | 'appointment.cancelled'
  | 'appointment.rescheduled'
  | 'appointment.professional_changed'
  | 'appointment.attendance_confirmed'
  | 'security.alert';

export interface StaffMemberTarget {
  userId: string;
  role: 'professional' | 'reception' | 'manager' | 'owner';
  pushToken?: string;
  /** Os outros aparelhos da mesma pessoa: o push vai para todos os ativos. */
  otherPushTokens?: readonly string[];
  /** Preferências de aviso do membro; avisos de segurança ignoram desligamento (REQ-NOT-043). */
  mutedKinds?: readonly StaffNotificationKind[];
}

export interface StaffDispatchInput {
  tenantId: string;
  branchId: string;
  appointmentId?: string;
  kind: StaffNotificationKind;
  title: string;
  body: string;
  targets: readonly StaffMemberTarget[];
}

export interface StaffDispatchResult {
  pushSentTo: string[];
  sseBroadcasted: boolean;
  dispatchedAt: Date;
}

export interface StaffTransport {
  sendPush(userId: string, token: string, payload: { title: string; body: string }): Promise<void>;
  publishSse(tenantId: string, branchId: string, event: { kind: StaffNotificationKind; title: string; body: string; appointmentId?: string }): Promise<void>;
}

/**
 * Avisos à equipe (T043, REQ-NOT-050/051/043).
 * Envia push para o `pro-mobile` dos alvos elegíveis e repassa pelo SSE ao painel.
 * Avisos de segurança (`security.alert`) nunca podem ser desligados.
 */
export async function dispatchStaffNotification(
  input: StaffDispatchInput,
  transport: StaffTransport,
  now: () => Date = () => new Date(),
): Promise<StaffDispatchResult> {
  const pushSentTo: string[] = [];
  const isSecurity = input.kind === 'security.alert';

  // A central primeiro: uma falha no push não pode tirar o aviso do painel.
  await transport.publishSse(input.tenantId, input.branchId, {
    kind: input.kind,
    title: input.title,
    body: input.body,
    ...(input.appointmentId !== undefined ? { appointmentId: input.appointmentId } : {}),
  });

  for (const target of input.targets) {
    const isMuted = !isSecurity && (target.mutedKinds?.includes(input.kind) ?? false);
    if (isMuted || !target.pushToken) continue;

    for (const token of [target.pushToken, ...(target.otherPushTokens ?? [])]) {
      await transport.sendPush(target.userId, token, { title: input.title, body: input.body });
    }
    pushSentTo.push(target.userId);
  }

  return {
    pushSentTo,
    sseBroadcasted: true,
    dispatchedAt: now(),
  };
}
