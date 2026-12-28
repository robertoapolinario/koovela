import Fastify, { type FastifyInstance } from 'fastify';
import { createEnvelope, newId, type Envelope } from '@koovela/platform-outbox';
import { ACTOR_HEADER, BRANCH_SCOPE_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, GRANTS_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import type { EngagementPorts } from '../clients/ports.ts';
import { domainModule } from '../index.ts';
import { engagementPlugin, type EngagementPluginOptions } from '../plugin.ts';
import type { EngagementSpaces } from '../tenant-db.ts';
import { GW_TOKEN } from './engagement-env.ts';

export interface Client {
  readonly name: string;
  readonly phone: string;
  readonly email: string | null;
}

/** Quem pede, com os cabeçalhos que o gateway monta. */
export interface As {
  readonly role: string;
  readonly accountId?: string;
  readonly branches?: readonly string[];
  readonly grants?: readonly string[];
  readonly authTime?: number;
}

export const teamHeaders = (tenantId: string, as: As): Record<string, string> => ({
  [GATEWAY_TOKEN_HEADER]: GW_TOKEN,
  [ACTOR_HEADER]: encodeActor({ kind: as.role === 'support' ? 'support' : 'staff', subject_id: as.accountId ?? newId(), tenant_id: tenantId, session_id: newId(), auth_time: as.authTime ?? 0 }),
  [TENANT_HEADER]: tenantId,
  [ROLES_HEADER]: as.role,
  ...(as.branches ? { [BRANCH_SCOPE_HEADER]: as.branches.join(',') } : {}),
  ...(as.grants ? { [GRANTS_HEADER]: as.grants.join(',') } : {}),
});

/** Entrega o evento aos consumidores registrados no domínio, como o worker faz; falha se nenhum o recebe. */
export async function deliver(...events: Envelope[]): Promise<void> {
  for (const env of events) {
    const exchange = `${env.event_type.split('.')[0]}.events`;
    const targets = (domainModule.consumers ?? []).filter((c) => c.topology.exchange === exchange && c.topology.bindings.includes(env.event_type));
    if (targets.length === 0) throw new Error(`nenhum consumidor registrado para ${env.event_type}`);
    for (const c of targets) await c.handle(undefined as never, env);
  }
}

export const eventOf = (tenantId: string, eventType: string, data: Record<string, unknown>, at: Date): Envelope => ({
  ...createEnvelope({ event_type: eventType, tenant_id: tenantId, actor: { type: 'system', id: 'teste' }, correlation_id: newId(), data }),
  occurred_at: at.toISOString(),
});

/** Portas da 003 e da 004 com um negócio por tenant e os contatos dados. */
export function recordsPorts(clients: ReadonlyMap<string, Client>, businessOf: ReadonlyMap<string, string>, health = false): EngagementPorts {
  return {
    async consumer(id) {
      const c = clients.get(id);
      return c ? { ...c, pre_registered: false } : null;
    },
    consumerByPhone: async (phone) => [...clients].find(([, c]) => c.phone.endsWith(phone))?.[0] ?? null,
    async businesses(tenantId) {
      const id = businessOf.get(tenantId);
      return id ? [{ business_id: id, name: 'Studio Sol', health_restrictions: health }] : [];
    },
  };
}

export async function recordsApp(spaces: EngagementSpaces, opts: Partial<EngagementPluginOptions>): Promise<FastifyInstance> {
  const app = Fastify({ genReqId: () => newId() });
  await app.register(engagementPlugin, { spaces, gatewayToken: GW_TOKEN, serviceToken: 'svc', careNotesEnabled: () => true, ...opts });
  return app;
}
