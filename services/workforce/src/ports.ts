import type { EngagementKind, RecipientState } from './db.ts';

export interface OpeningIntervalLocal {
  readonly start: string;
  readonly end: string;
}

export interface OpeningHoursView {
  readonly timezone: string;
  readonly version: number;
  readonly weekly: readonly { readonly weekday: number; readonly intervals: readonly OpeningIntervalLocal[] }[];
  readonly exceptions: readonly {
    readonly date: string;
    readonly kind: 'closed' | 'special_hours';
    readonly intervals: readonly OpeningIntervalLocal[];
  }[];
}

export interface BusinessSummaryItem {
  readonly business_id: string;
  readonly vertical_code: string;
  readonly cluster: string;
  readonly category: string;
  readonly health_restrictions: boolean;
  readonly price_display: 'public' | 'never';
  readonly branches: readonly { readonly branch_id: string; readonly name: string; readonly timezone: string }[];
}

export interface WorkforcePorts {
  readonly identity: {
    inviteStaff(input: {
      readonly tenantId: string;
      readonly email: string;
      readonly role: 'professional';
      readonly branchIds?: readonly string[] | undefined;
      readonly invitedBy: string;
    }): Promise<{ invitation_id: string; expires_at: string }>;
    revokeProfessionalRole(input: {
      readonly tenantId: string;
      readonly personId: string;
      readonly actorAccountId?: string | undefined;
    }): Promise<{ revoked: boolean }>;
    resolvePersonId?(input: { readonly accountId: string; readonly tenantId: string }): Promise<string | null>;
  };
  readonly tenancy: {
    getBranchHours(input: { readonly tenantId: string; readonly branchId: string }): Promise<OpeningHoursView | null>;
    getBusinessesSummary(input: { readonly tenantId: string }): Promise<BusinessSummaryItem[]>;
  };
  readonly catalog: {
    /** Etapas de serviço de um combo (para validar REQ-EQP-011); undefined se não for combo ou sem consulta. */
    getComboStepServiceIds(input: { readonly tenantId: string; readonly comboId: string }): Promise<string[] | null>;
  };
  readonly appointments: {
    /** Agendamentos futuros no intervalo (null quando spec 009 ainda não está ativa). */
    countFutureForProfessional(input: {
      readonly tenantId: string;
      readonly professionalId: string;
      readonly branchId?: string | undefined;
      readonly fromUtc: Date;
      readonly toUtc?: Date | undefined;
    }): Promise<number | null>;
    /** Agendamentos na data calendário (para aprovar troca de turno). */
    countOnDate(input: {
      readonly tenantId: string;
      readonly professionalId: string;
      readonly branchId: string;
      readonly dateIso: string;
    }): Promise<number | null>;
  };
  readonly psp: {
    /** Verificação de recebedor PJ/autônomo vs risco CLT (D53). */
    recipientStateFor(input: { readonly tenantId: string; readonly professionalId: string; readonly engagementKind: EngagementKind }): Promise<RecipientState>;
  };
}

/** Quem aceitou o convite de colaborador no tenant, com todos os convites enviados ao e-mail da pessoa (003). */
export type AcceptedInvitationsPort = (tenantId: string) => Promise<
  readonly { readonly person_id: string; readonly invitations: readonly { readonly invitation_id: string; readonly invited_by: string; readonly created_at: string }[] }[]
>;

export function httpAcceptedInvitations(opts: { readonly baseUrl: string; readonly token: string | undefined }): AcceptedInvitationsPort {
  return async (tenantId) => {
    if (!opts.token) throw new Error('IDENTITY_SERVICE_TOKEN ausente: convites aceitos não podem ser lidos');
    const res = await fetch(`${opts.baseUrl}/v1/internal/identity/staff/accepted-invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${opts.token}` },
      body: JSON.stringify({ tenant_id: tenantId }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`identity accepted-invitations falhou: ${res.status}`);
    return ((await res.json()) as { items: Awaited<ReturnType<AcceptedInvitationsPort>> }).items;
  };
}

export function defaultPorts(opts: {
  readonly coreBaseUrl?: string | undefined;
  readonly identityToken?: () => string | undefined;
  readonly tenancyToken?: () => string | undefined;
  readonly catalogToken?: () => string | undefined;
  readonly schedulingToken?: () => string | undefined;
  readonly gatewayToken?: () => string | undefined;
}): WorkforcePorts {
  const base = opts.coreBaseUrl ?? 'http://127.0.0.1:8080';
  return {
    identity: {
      async inviteStaff(input) {
        const tok = opts.identityToken?.();
        if (!tok) return { invitation_id: input.invitedBy, expires_at: new Date(Date.now() + 7 * 86_400_000).toISOString() };
        const res = await fetch(`${base}/v1/internal/identity/staff/invite`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
          body: JSON.stringify({
            tenant_id: input.tenantId,
            email: input.email,
            role: input.role,
            ...(input.branchIds?.length ? { branch_ids: input.branchIds } : {}),
            invited_by: input.invitedBy,
          }),
        });
        if (!res.ok) throw new Error(`identity inviteStaff falhou: ${res.status}`);
        return (await res.json()) as { invitation_id: string; expires_at: string };
      },
      async revokeProfessionalRole(input) {
        const tok = opts.identityToken?.();
        if (!tok) return { revoked: false };
        const res = await fetch(`${base}/v1/internal/identity/staff/revoke-role`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${tok}` },
          body: JSON.stringify({
            tenant_id: input.tenantId,
            person_id: input.personId,
            role: 'professional',
            ...(input.actorAccountId ? { actor_account_id: input.actorAccountId } : {}),
          }),
        });
        if (!res.ok) throw new Error(`identity revokeProfessionalRole falhou: ${res.status}`);
        return (await res.json()) as { revoked: boolean };
      },
      async resolvePersonId(input) {
        const gw = opts.gatewayToken?.();
        if (!gw) return null;
        const actor = Buffer.from(
          JSON.stringify({ kind: 'staff', subject_id: input.accountId, session_id: input.accountId, tenant_id: input.tenantId, auth_time: 0 }),
          'utf8',
        ).toString('base64url');
        const res = await fetch(`${base}/v1/internal/identity/authz-context`, {
          headers: { 'x-koovela-gateway-token': gw, 'x-koovela-actor': actor },
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { subject_id?: string };
        return body.subject_id ?? null;
      },
    },
    tenancy: {
      async getBranchHours(input) {
        const tok = opts.tenancyToken?.();
        if (!tok) return null;
        const res = await fetch(`${base}/v1/internal/tenancy/branches/${input.branchId}/hours`, {
          headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': input.tenantId },
        });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`tenancy getBranchHours falhou: ${res.status}`);
        return (await res.json()) as OpeningHoursView;
      },
      async getBusinessesSummary(input) {
        const tok = opts.tenancyToken?.();
        if (!tok) return [];
        const res = await fetch(`${base}/v1/internal/tenancy/businesses/summary`, {
          headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': input.tenantId },
        });
        if (!res.ok) throw new Error(`tenancy getBusinessesSummary falhou: ${res.status}`);
        const body = (await res.json()) as { items?: BusinessSummaryItem[] };
        return body.items ?? [];
      },
    },
    catalog: {
      async getComboStepServiceIds(input) {
        const tok = opts.catalogToken?.();
        if (!tok) return null;
        const res = await fetch(`${base}/v1/internal/catalog/combos/${input.comboId}/plan`, {
          headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': input.tenantId },
        });
        if (!res.ok) return null;
        const body = (await res.json()) as { steps?: { service_id: string }[] };
        return body.steps ? body.steps.map((s) => s.service_id) : null;
      },
    },
    appointments: {
      async countFutureForProfessional(input) {
        const tok = opts.schedulingToken?.();
        if (!tok) return null;
        const to = input.toUtc ?? new Date(input.fromUtc.getTime() + 365 * 86_400_000);
        const qs = new URLSearchParams({
          professional_id: input.professionalId,
          from: input.fromUtc.toISOString(),
          to: to.toISOString(),
          ...(input.branchId ? { branch_id: input.branchId } : {}),
        });
        try {
          const res = await fetch(`${base}/v1/internal/scheduling/appointments/in-window?${qs.toString()}`, {
            headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': input.tenantId },
            signal: AbortSignal.timeout(3000),
          });
          if (!res.ok) return null;
          const body = (await res.json()) as { count?: number };
          return typeof body.count === 'number' ? body.count : null;
        } catch {
          return null;
        }
      },
      async countOnDate(input) {
        const tok = opts.schedulingToken?.();
        if (!tok) return null;
        const from = new Date(`${input.dateIso}T00:00:00.000Z`);
        const to = new Date(`${input.dateIso}T23:59:59.999Z`);
        const qs = new URLSearchParams({
          branch_id: input.branchId,
          professional_id: input.professionalId,
          from: from.toISOString(),
          to: to.toISOString(),
        });
        try {
          const res = await fetch(`${base}/v1/internal/scheduling/appointments/in-window?${qs.toString()}`, {
            headers: { authorization: `Bearer ${tok}`, 'x-tenant-id': input.tenantId },
            signal: AbortSignal.timeout(3000),
          });
          if (!res.ok) return null;
          const body = (await res.json()) as { count?: number };
          return typeof body.count === 'number' ? body.count : null;
        } catch {
          return null;
        }
      },
    },
    psp: {
      recipientStateFor: async ({ engagementKind }) => (engagementKind === 'clt' ? 'split_risk' : 'pending'),
    },
  };
}
