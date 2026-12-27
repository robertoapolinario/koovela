export interface IdentityPort {
  preRegisterConsumer(input: {
    readonly name: string;
    readonly phone: string;
    readonly tenantId: string;
  }): Promise<{ readonly consumer_id: string }>;
  lookupConsumerByPhone(input: { readonly phone: string }): Promise<{ readonly consumer_id: string } | null>;
  /** Nome e celular de quem está na fila do próprio negócio (spec 014, US3); nulo se a conta não existe mais. */
  getConsumerContact?(input: { readonly consumerId: string }): Promise<{ readonly name: string; readonly phone: string } | null>;
}

export function httpIdentityClient(opts: {
  readonly baseUrl: string;
  readonly token: () => string | undefined;
}): IdentityPort {
  return {
    async preRegisterConsumer({ name, phone, tenantId }) {
      const tok = opts.token();
      if (!tok) throw new Error('IDENTITY_SERVICE_TOKEN ausente para pré-cadastro');
      const res = await fetch(`${opts.baseUrl}/v1/internal/identity/consumers/pre-register`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name, phone, tenant_id: tenantId }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) throw new Error(`identity preRegisterConsumer falhou: ${res.status}`);
      return (await res.json()) as { consumer_id: string };
    },
    async lookupConsumerByPhone({ phone }) {
      const tok = opts.token();
      if (!tok) return null;
      const res = await fetch(`${opts.baseUrl}/v1/internal/identity/consumers/lookup-by-phone`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify({ phone }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`identity lookupConsumerByPhone falhou: ${res.status}`);
      return (await res.json()) as { consumer_id: string };
    },
    async getConsumerContact({ consumerId }) {
      const tok = opts.token();
      if (!tok) return null;
      const res = await fetch(`${opts.baseUrl}/v1/internal/identity/consumers/contact`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify({ consumer_id: consumerId }),
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`identity getConsumerContact falhou: ${res.status}`);
      const { name, phone } = (await res.json()) as { name: string; phone: string };
      return { name, phone };
    },
  };
}
