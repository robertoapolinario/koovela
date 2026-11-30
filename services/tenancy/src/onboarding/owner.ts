import { loadKeys } from '@koovela/platform-config';
import { AppError } from '@koovela/platform-errors';

/**
 * Proprietário direto no tenant criado pelo onboarding (spec 003, REQ-IDN-084): rota interna do
 * `identity` com a credencial de serviço `IDENTITY_SERVICE_TOKEN`. O `account_id` é o do ator que
 * iniciou o onboarding, confirmado pelo gateway, nunca o do corpo da requisição.
 */
export type OwnerGranter = (input: { readonly tenantId: string; readonly accountId: string; readonly roles: readonly ('owner' | 'professional')[] }) => Promise<{ person_id: string; roles: string[] }>;

export function identityOwnerGranter(opts: { readonly coreUrl?: string; readonly token?: string; readonly fetch?: typeof fetch } = {}): OwnerGranter {
  return async (input) => {
    const cfg = opts.coreUrl && opts.token ? undefined : loadKeys(['CORE_URL', 'IDENTITY_SERVICE_TOKEN']);
    const f = opts.fetch ?? fetch;
    const res = await f(new URL('/v1/internal/identity/tenant-owners', opts.coreUrl ?? String(cfg?.CORE_URL)), {
      method: 'POST',
      headers: { authorization: `Bearer ${opts.token ?? String(cfg?.IDENTITY_SERVICE_TOKEN ?? '')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ tenant_id: input.tenantId, account_id: input.accountId, roles: input.roles }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new AppError('platform.dependency_unavailable', 503, { vars: { dependency: 'identity' } });
    return (await res.json()) as { person_id: string; roles: string[] };
  };
}
