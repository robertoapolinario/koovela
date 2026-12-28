/** O que o domínio lê dos outros pelas APIs internas. O nome só passa: guarda-se apenas "Ana S." (REQ-AVA-014). */
export interface ConsumerIdentity {
  readonly name: string;
  /** Cadastro feito pela recepção, sem o celular confirmado por OTP. */
  readonly pre_registered: boolean;
  /** Celular em E.164 e e-mail confirmado, para a ficha e a exportação da base (020); nunca guardados aqui. */
  readonly phone?: string;
  readonly email?: string | null;
  /** A mesma pessoa tem vínculo ativo na equipe do tenant consultado (REQ-AVA-040). */
  readonly tenant_staff?: boolean;
}

export interface BusinessView {
  readonly business_id: string;
  readonly health_restrictions: boolean;
  readonly name?: string;
  readonly branches?: readonly { readonly branch_id: string; readonly name: string }[];
}

interface BusinessSummary extends BusinessView {
  readonly slug: string;
  readonly state: string;
}

export interface BusinessDocumentView {
  readonly business_id: string;
  readonly name: string;
  readonly person_type: 'individual' | 'company' | null;
  readonly document_formatted: string | null;
  readonly has_document: boolean;
}

export interface CareOtpIssueView {
  readonly challenge_id: string;
  readonly phone_masked: string;
  readonly expires_at: string;
}

export interface EngagementPorts {
  /** `null`: a conta não existe mais ou foi desativada. */
  consumer(consumerId: string, tenantId?: string): Promise<ConsumerIdentity | null>;
  /** Dono do celular, para a busca na base (020). `null`: ninguém ou número inválido. */
  consumerByPhone?(phone: string): Promise<string | null>;
  /** Nome de quem da equipe escreveu, por id da conta (020). */
  staffNames?(tenantId: string, accountIds: readonly string[]): Promise<Readonly<Record<string, string>>>;
  businesses(tenantId: string): Promise<readonly BusinessView[]>;
  businessDocument?(tenantId: string, businessId: string): Promise<BusinessDocumentView | null>;
  careOtpIssue?(tenantId: string, input: { readonly consumerId: string; readonly ip: string }): Promise<CareOtpIssueView>;
  careOtpVerify?(tenantId: string, input: { readonly challengeId: string; readonly consumerId: string; readonly code: string }): Promise<{ readonly verified: boolean }>;
}

/** Negócio que o público pode ver agora: assinatura ativa, página publicada e fora da área da saúde. */
export interface VisibleBusiness {
  readonly business_id: string;
  readonly slug: string;
}

export interface StorefrontPort {
  visibleBusinesses(tenantId: string): Promise<readonly VisibleBusiness[]>;
}

export interface HttpPortsOptions {
  readonly baseUrl: string;
  readonly tokens: { readonly identity?: string | undefined; readonly tenancy?: string | undefined };
  readonly fetch?: typeof fetch | undefined;
}

export function httpPorts(opts: HttpPortsOptions): EngagementPorts & StorefrontPort {
  const f = opts.fetch ?? fetch;
  async function call<T>(service: keyof HttpPortsOptions['tokens'], path: string, init: RequestInit): Promise<T | null> {
    const token = opts.tokens[service];
    if (!token) throw new Error(`credencial de serviço ausente: ${service}`);
    const res = await f(`${opts.baseUrl}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    if (res.status === 404) return null;
    if (!res.ok) {
      let detail: string | undefined;
      try {
        const body = (await res.json()) as { code?: string };
        detail = body.code;
      } catch {
        detail = undefined;
      }
      const err = new Error(detail ?? `${service} respondeu ${res.status}`) as Error & { code?: string; status?: number };
      if (detail) err.code = detail;
      err.status = res.status;
      throw err;
    }
    return (await res.json()) as T;
  }
  const summary = async (tenantId: string) =>
    (await call<{ items?: BusinessSummary[] }>('tenancy', '/v1/internal/tenancy/businesses/summary', { headers: { 'x-tenant-id': tenantId } }))?.items ?? [];
  return {
    consumer: (consumerId, tenantId) =>
      call<ConsumerIdentity>('identity', '/v1/internal/identity/consumers/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ consumer_id: consumerId, tenant_id: tenantId }),
      }),
    async consumerByPhone(phone) {
      try {
        const r = await call<{ consumer_id: string }>('identity', '/v1/internal/identity/consumers/lookup-by-phone', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ phone }),
        });
        return r?.consumer_id ?? null;
      } catch (err) {
        if ((err as { code?: string }).code === 'identity.phone_invalid') return null;
        throw err;
      }
    },
    async staffNames(tenantId, accountIds) {
      const r = await call<{ items: { account_id: string; display_name: string }[] }>('identity', '/v1/internal/identity/staff/names', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tenant_id: tenantId, account_ids: accountIds }),
      });
      return Object.fromEntries((r?.items ?? []).map((i) => [i.account_id, i.display_name]));
    },
    businesses: summary,
    businessDocument: (tenantId, businessId) =>
      call<BusinessDocumentView>('tenancy', `/v1/internal/tenancy/businesses/${businessId}/document`, { headers: { 'x-tenant-id': tenantId } }),
    async careOtpIssue(_tenantId, input) {
      const r = await call<CareOtpIssueView>('identity', '/v1/internal/identity/care-consent/otp', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ consumer_id: input.consumerId, ip: input.ip }),
      });
      if (!r) throw new Error('platform.not_found');
      return r;
    },
    async careOtpVerify(_tenantId, input) {
      const r = await call<{ verified: boolean }>('identity', '/v1/internal/identity/care-consent/otp/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ challenge_id: input.challengeId, consumer_id: input.consumerId, code: input.code }),
      });
      if (!r) throw new Error('identity.otp_invalid');
      return r;
    },
    async visibleBusinesses(tenantId) {
      const [tenant, businesses] = await Promise.all([call<{ state?: string }>('tenancy', `/v1/internal/tenancy/tenants/${tenantId}`, {}), summary(tenantId)]);
      if (tenant?.state !== 'active') return [];
      return businesses.filter((b) => b.state === 'published' && b.health_restrictions === false).map(({ business_id, slug }) => ({ business_id, slug }));
    },
  };
}
