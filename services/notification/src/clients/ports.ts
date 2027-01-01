import { AppError } from '@koovela/platform-errors';

/** O que o domínio lê dos outros pelas APIs internas. Nada disso é guardado: nome e contato só passam pelo envio. */
export interface ConsumerContact {
  readonly name: string;
  readonly phone: string;
  /** Só o e-mail confirmado (REQ-NOT-003). */
  readonly email: string | null;
  readonly pre_registered: boolean;
}

export interface BusinessView {
  readonly business_id: string;
  readonly name?: string | undefined;
  readonly health_restrictions: boolean;
  readonly branches: readonly { readonly branch_id: string; readonly name: string; readonly timezone: string; readonly address_full?: string | null | undefined }[];
}

export interface NotificationPorts {
  /** `null`: a conta não existe mais ou foi desativada. */
  contact(consumerId: string): Promise<ConsumerContact | null>;
  businesses(tenantId: string): Promise<readonly BusinessView[]>;
  itemName(input: { readonly tenantId: string; readonly branchId: string; readonly itemKind: string; readonly itemId: string; readonly at: Date }): Promise<string | null>;
  /** Nome público de quem atende, na oferta de horário ocioso; `null` se a pessoa não atende mais aquele serviço. */
  professionalName?(input: { readonly tenantId: string; readonly branchId: string; readonly itemKind: string; readonly itemId: string; readonly professionalId: string }): Promise<string | null>;
  /** Estado atual do agendamento na 009; `null` se ele não existe. */
  appointmentState(tenantId: string, appointmentId: string): Promise<string | null>;
  /** Link de uso único emitido pelo `engagement` na hora do envio (spec 020). */
  careConsentLink?(tenantId: string, requestId: string): Promise<{ readonly token: string; readonly expires_at: string } | null>;
  /** Pede código OTP com propósito exclusivo `appointment_manage` pela `003` (`identity`) (REQ-NOT-022). */
  requestManageOtp?(input: { readonly consumerId: string; readonly ip: string }): Promise<{ readonly challenge_id: string; readonly phone_masked: string; readonly expires_at: string }>;
  /** Confere OTP com propósito exclusivo `appointment_manage` pela `003` (`identity`) antes de remarcar ou cancelar (REQ-NOT-022). */
  verifyManageOtp?(input: { readonly challengeId: string; readonly consumerId: string; readonly code: string }): Promise<{ readonly verified: boolean }>;
  /** O que a política deixa o consumidor fazer agora (`010`); `null` sem política. */
  appointmentPolicy?(tenantId: string, appointmentId: string): Promise<{ readonly can_cancel: boolean; readonly can_reschedule: boolean } | null>;
  /** Cancela o agendamento pela `009` (`scheduling`) depois de validar o OTP. */
  cancelAppointment?(input: { readonly tenantId: string; readonly appointmentId: string; readonly consumerId: string; readonly reason?: string | null }): Promise<{ readonly appointment_id: string; readonly state: string }>;
  /** Remarca o agendamento pela `009` (`scheduling`) depois de validar o OTP. */
  rescheduleAppointment?(input: { readonly tenantId: string; readonly appointmentId: string; readonly consumerId: string; readonly startsAt: string }): Promise<{ readonly appointment_id: string; readonly state: string; readonly starts_at: string }>;
}

export interface HttpPortsOptions {
  readonly baseUrl: string;
  readonly tokens: { readonly identity?: string | undefined; readonly tenancy?: string | undefined; readonly catalog?: string | undefined; readonly scheduling?: string | undefined; readonly workforce?: string | undefined; readonly engagement?: string | undefined };
  readonly fetch?: typeof fetch | undefined;
}

export function httpPorts(opts: HttpPortsOptions): NotificationPorts {
  const f = opts.fetch ?? fetch;
  async function call<T>(service: keyof HttpPortsOptions['tokens'], path: string, init: { readonly tenantId?: string; readonly body?: unknown } = {}): Promise<T | null> {
    const token = opts.tokens[service];
    if (!token) throw new Error(`credencial de serviço ausente: ${service}`);
    const res = await f(`${opts.baseUrl}${path}`, {
      method: init.body === undefined ? 'GET' : 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.tenantId ? { 'x-tenant-id': init.tenantId } : {}),
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 404) return null;
    // Limite de códigos da 003: a pessoa precisa saber quanto esperar.
    if (service === 'identity' && res.status === 429) throw new AppError('identity.otp_rate_limited', 429, { vars: { retry_after: Number(res.headers.get('retry-after')) || 60 } });
    // A 009 recusou pela regra (política, estado, horário ocupado): a pessoa precisa saber o motivo.
    if (service === 'scheduling' && res.status === 409) {
      const code = ((await res.json().catch(() => null)) as { code?: unknown } | null)?.code;
      if (typeof code === 'string' && code.startsWith('scheduling.')) throw new AppError(code, 409);
    }
    if (!res.ok) throw new Error(`${service} respondeu ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    contact: (consumerId) => call<ConsumerContact>('identity', '/v1/internal/identity/consumers/contact', { body: { consumer_id: consumerId } }),
    async businesses(tenantId) {
      return (await call<{ items?: BusinessView[] }>('tenancy', '/v1/internal/tenancy/businesses/summary', { tenantId }))?.items ?? [];
    },
    async itemName({ tenantId, branchId, itemKind, itemId, at }) {
      const query = new URLSearchParams({ branch_id: branchId, at: at.toISOString() }).toString();
      const path = itemKind === 'combo' ? `combos/${itemId}/plan` : `services/${itemId}/version`;
      return (await call<{ name?: string }>('catalog', `/v1/internal/catalog/${path}?${query}`, { tenantId }))?.name ?? null;
    },
    async professionalName({ tenantId, branchId, itemKind, itemId, professionalId }) {
      const query = new URLSearchParams({ branch_id: branchId, item_kind: itemKind, item_id: itemId }).toString();
      const r = await call<{ items: { professional_id: string; display_name: string }[] }>('workforce', `/v1/internal/workforce/eligible-professionals?${query}`, { tenantId });
      return r?.items.find((p) => p.professional_id === professionalId)?.display_name ?? null;
    },
    async appointmentState(tenantId, appointmentId) {
      const r = await call<{ items: { appointment_id: string; state: string }[] }>('scheduling', '/v1/internal/scheduling/appointments/states', {
        tenantId,
        body: { appointment_ids: [appointmentId] },
      });
      return r?.items[0]?.state ?? null;
    },
    careConsentLink: (tenantId, requestId) =>
      call<{ token: string; expires_at: string }>('engagement', '/v1/internal/engagement/care-consents/link', {
        tenantId,
        body: { request_id: requestId },
      }),
    async requestManageOtp({ consumerId, ip }) {
      const r = await call<{ challenge_id: string; phone_masked: string; expires_at: string }>(
        'identity',
        '/v1/internal/identity/appointment-manage/otp',
        { body: { consumer_id: consumerId, ip } },
      );
      if (!r) throw new Error('consumidor não encontrado para envio de OTP');
      return r;
    },
    async verifyManageOtp({ challengeId, consumerId, code }) {
      const token = opts.tokens.identity;
      if (!token) throw new Error('credencial de serviço ausente: identity');
      const res = await f(`${opts.baseUrl}/v1/internal/identity/appointment-manage/otp/verify`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: challengeId, consumer_id: consumerId, code }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404 || res.status === 422) {
        return { verified: false };
      }
      if (!res.ok) throw new Error(`identity respondeu ${res.status}`);
      const body = (await res.json()) as { verified?: boolean };
      return { verified: body.verified === true };
    },
    appointmentPolicy: (tenantId, appointmentId) =>
      call<{ can_cancel: boolean; can_reschedule: boolean }>('scheduling', '/v1/internal/scheduling/policy/evaluate', {
        tenantId,
        body: { appointment_id: appointmentId, at: new Date().toISOString() },
      }),
    async cancelAppointment({ tenantId, appointmentId, consumerId, reason }) {
      const r = await call<{ appointment_id: string; state: string }>(
        'scheduling',
        `/v1/internal/scheduling/appointments/${appointmentId}/cancel`,
        { tenantId, body: { consumer_id: consumerId, reason: reason ?? null } },
      );
      if (!r) throw new Error('agendamento não encontrado para cancelamento');
      return r;
    },
    async rescheduleAppointment({ tenantId, appointmentId, consumerId, startsAt }) {
      const r = await call<{ appointment_id: string; state: string; starts_at: string }>(
        'scheduling',
        `/v1/internal/scheduling/appointments/${appointmentId}/reschedule`,
        { tenantId, body: { consumer_id: consumerId, starts_at: startsAt } },
      );
      if (!r) throw new Error('agendamento não encontrado para remarcação');
      return r;
    },
  };
}
