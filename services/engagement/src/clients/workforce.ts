import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';

type Headers = Readonly<Record<string, string | string[] | undefined>>;

/** Quem é, na equipe (007), a pessoa que fez o pedido. */
export interface OwnProfessionalPort {
  /** `null`: a pessoa não atende neste negócio. */
  ownProfessionalId(tenantId: string, headers: Headers): Promise<string | null>;
}

const FORWARDED = [GATEWAY_TOKEN_HEADER, ACTOR_HEADER, ROLES_HEADER, BRANCH_SCOPE_HEADER];

/** Pergunta à 007 com a identidade que o gateway já resolveu, como faz o cadastro de recebedor (012). */
export function httpOwnProfessional(opts: { readonly baseUrl: string; readonly fetch?: typeof fetch | undefined }): OwnProfessionalPort {
  const f = opts.fetch ?? fetch;
  return {
    async ownProfessionalId(tenantId, headers) {
      const forwarded: Record<string, string> = { [TENANT_HEADER]: tenantId };
      for (const name of FORWARDED) {
        const value = headers[name];
        if (typeof value === 'string') forwarded[name] = value;
      }
      const res = await f(`${opts.baseUrl}/v1/pro/profile`, { headers: forwarded, signal: AbortSignal.timeout(3000) });
      if (res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new Error(`workforce respondeu ${res.status}`);
      return ((await res.json()) as { professional_id?: string }).professional_id ?? null;
    },
  };
}

/** Nome de quem atendeu, para a fila de moderação. */
export interface ProfessionalNamePort {
  professionalName(tenantId: string, professionalId: string): Promise<string | null>;
}

export function httpProfessionalName(opts: { readonly baseUrl: string; readonly token: string | undefined; readonly fetch?: typeof fetch | undefined }): ProfessionalNamePort {
  const f = opts.fetch ?? fetch;
  return {
    async professionalName(tenantId, professionalId) {
      if (!opts.token) throw new Error('credencial de serviço ausente: workforce');
      const res = await f(`${opts.baseUrl}/v1/internal/workforce/professionals/${professionalId}`, {
        headers: { authorization: `Bearer ${opts.token}`, [TENANT_HEADER]: tenantId },
        signal: AbortSignal.timeout(3000),
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`workforce respondeu ${res.status}`);
      return ((await res.json()) as { display_name?: string }).display_name ?? null;
    },
  };
}
