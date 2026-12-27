/** O que o domínio lê dos outros pelas APIs internas. O nome só passa: guarda-se apenas "Ana S." (REQ-AVA-014). */
export interface ConsumerIdentity {
  readonly name: string;
  /** Cadastro feito pela recepção, sem o celular confirmado por OTP. */
  readonly pre_registered: boolean;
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

export interface EngagementPorts {
  /** `null`: a conta não existe mais ou foi desativada. */
  consumer(consumerId: string, tenantId?: string): Promise<ConsumerIdentity | null>;
  businesses(tenantId: string): Promise<readonly BusinessView[]>;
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
    if (!res.ok) throw new Error(`${service} respondeu ${res.status}`);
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
    businesses: summary,
    async visibleBusinesses(tenantId) {
      const [tenant, businesses] = await Promise.all([call<{ state?: string }>('tenancy', `/v1/internal/tenancy/tenants/${tenantId}`, {}), summary(tenantId)]);
      if (tenant?.state !== 'active') return [];
      return businesses.filter((b) => b.state === 'published' && b.health_restrictions === false).map(({ business_id, slug }) => ({ business_id, slug }));
    },
  };
}
