import { currentTenant } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';

/**
 * Casos de isolamento do `identity` com credenciais reais (spec 003, T059; REQ-IDN-042, SC-004): a
 * equipe de um tenant não alcança vínculos, convites nem a lista da equipe de outro. As chamadas
 * passam pelo gateway (authn, tenant na borda, autorização) até o `core`. Rodam em
 * `identity.isolation.int.test.ts` (pnpm test:isolation).
 */
export interface IdentityIsolationDeps {
  /** Requisição pelo gateway com a credencial do Proprietário do tenant indicado. */
  readonly asOwnerOf: (tenantId: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: unknown) => Promise<{ status: number; body: unknown }>;
  /** Cria um vínculo de Colaborador no tenant; devolve o membership_id. */
  readonly seedMember: (tenantId: string) => Promise<{ membership_id: string; display_name: string }>;
  /** Cria um convite pendente no tenant; devolve o invitation_id. */
  readonly seedInvitation: (tenantId: string) => Promise<string>;
}

const status = (r: { status: number }) => ({ kind: 'endpoint' as const, status: r.status });

export function registerIdentityIsolationCases(d: IdentityIsolationDeps): void {
  registerIsolationCase<string>({
    domain: 'identity',
    name: 'PATCH /v1/tenant/team/members/{id} (papel) de outro tenant',
    kind: 'endpoint',
    seed: async (owner) => (await d.seedMember(owner.tenant_id)).membership_id,
    attempt: async (id) => status(await d.asOwnerOf(currentTenant() as string, 'PATCH', `/v1/tenant/team/members/${id}`, { role: 'professional' })),
  });
  registerIsolationCase<string>({
    domain: 'identity',
    name: 'DELETE /v1/tenant/team/members/{id} de outro tenant',
    kind: 'endpoint',
    seed: async (owner) => (await d.seedMember(owner.tenant_id)).membership_id,
    attempt: async (id) => status(await d.asOwnerOf(currentTenant() as string, 'DELETE', `/v1/tenant/team/members/${id}`)),
  });
  registerIsolationCase<string>({
    domain: 'identity',
    name: 'DELETE /v1/tenant/team/members/{id}/sessions de outro tenant',
    kind: 'endpoint',
    seed: async (owner) => (await d.seedMember(owner.tenant_id)).membership_id,
    attempt: async (id) => status(await d.asOwnerOf(currentTenant() as string, 'DELETE', `/v1/tenant/team/members/${id}/sessions`)),
  });
  registerIsolationCase<string>({
    domain: 'identity',
    name: 'DELETE /v1/tenant/team/invitations/{id} de outro tenant',
    kind: 'endpoint',
    seed: async (owner) => d.seedInvitation(owner.tenant_id),
    attempt: async (id) => status(await d.asOwnerOf(currentTenant() as string, 'DELETE', `/v1/tenant/team/invitations/${id}`)),
  });
  registerIsolationCase<string>({
    domain: 'identity',
    name: 'GET /v1/tenant/team: membro de outro tenant na lista',
    kind: 'cacheRead',
    seed: async (owner) => (await d.seedMember(owner.tenant_id)).membership_id,
    attempt: async (id) => {
      const r = await d.asOwnerOf(currentTenant() as string, 'GET', '/v1/tenant/team');
      const members = (r.body as { members?: { membership_id: string }[] }).members ?? [];
      return { kind: 'cacheRead', value: members.find((m) => m.membership_id === id) };
    },
  });
}
