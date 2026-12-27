/** O que o domínio lê dos outros pelas APIs internas. O nome só passa: guarda-se apenas "Ana S." (REQ-AVA-014). */
export interface ConsumerIdentity {
  readonly name: string;
  /** Cadastro feito pela recepção, sem o celular confirmado por OTP. */
  readonly pre_registered: boolean;
}

export interface BusinessView {
  readonly business_id: string;
  readonly health_restrictions: boolean;
}

export interface EngagementPorts {
  /** `null`: a conta não existe mais ou foi desativada. */
  consumer(consumerId: string): Promise<ConsumerIdentity | null>;
  businesses(tenantId: string): Promise<readonly BusinessView[]>;
}

export interface HttpPortsOptions {
  readonly baseUrl: string;
  readonly tokens: { readonly identity?: string | undefined; readonly tenancy?: string | undefined };
  readonly fetch?: typeof fetch | undefined;
}

export function httpPorts(opts: HttpPortsOptions): EngagementPorts {
  const f = opts.fetch ?? fetch;
  async function call<T>(service: keyof HttpPortsOptions['tokens'], path: string, init: RequestInit): Promise<T | null> {
    const token = opts.tokens[service];
    if (!token) throw new Error(`credencial de serviço ausente: ${service}`);
    const res = await f(`${opts.baseUrl}${path}`, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`${service} respondeu ${res.status}`);
    return (await res.json()) as T;
  }
  return {
    consumer: (consumerId) =>
      call<ConsumerIdentity>('identity', '/v1/internal/identity/consumers/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ consumer_id: consumerId }),
      }),
    async businesses(tenantId) {
      return (await call<{ items?: BusinessView[] }>('tenancy', '/v1/internal/tenancy/businesses/summary', { headers: { 'x-tenant-id': tenantId } }))?.items ?? [];
    },
  };
}
