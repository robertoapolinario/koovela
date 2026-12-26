import type { FastifyInstance } from 'fastify';
import { newId } from '@koovela/platform-outbox';
import { currentTenant, uuidToBin } from '@koovela/platform-tenancy';
import { registerIsolationCase } from '@koovela/testing-isolation';
import type { DbManageLinkStore } from './manage-link/db-manage-link.ts';

/** O mesmo segredo de link, apresentado no espaço do tenant de quem pede. */
const presentedBy = (tenantId: string, token: string): string =>
  Buffer.concat([uuidToBin(tenantId), Buffer.from(token, 'base64url').subarray(16)]).toString('base64url');

/** Casos de isolamento da spec 011 (T052; REQ-NOT-070, CONST II): recurso de outro tenant responde 404. */
export function registerNotificationIsolationCases(d: { readonly app: FastifyInstance; readonly links: DbManageLinkStore }): void {
  const seed = async (): Promise<string> => {
    const { token } = await d.links.issue({
      tenantId: currentTenant() as string,
      appointmentId: newId(),
      consumerId: newId(),
      appointmentAt: new Date(Date.now() + 3_600_000),
    });
    return token;
  };
  for (const [method, suffix] of [['GET', ''], ['POST', '/confirm-attendance']] as const) {
    registerIsolationCase<string>({
      domain: 'notification',
      name: `spec 011: ${method} /v1/a/{token}${suffix} de outro tenant`,
      kind: 'endpoint',
      seed,
      attempt: async (token, { actor }) => {
        const res = await d.app.inject({
          method,
          url: `/v1/a/${presentedBy(actor.tenant_id, token)}${suffix}`,
          ...(method === 'POST' ? { payload: { channel: 'web_link' } } : {}),
        });
        return { kind: 'endpoint', status: res.statusCode };
      },
    });
  }
}
