import type { Envelope, Topology } from '@koovela/platform-outbox';
import { OFFER_CHANNELS, type OfferChannel } from '@koovela/platform-crypto';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Kysely, Transaction } from 'kysely';
import type { SchedulingPorts } from '../clients/index.ts';
import type { BusinessSummaryView } from '../clients/tenancy.ts';
import type { SchedulingGlobalDb, SchedulingProjectionsDb, SchedulingTenantDb } from '../db.ts';
import { IDENTITY_EXCHANGE } from '../domain.ts';
import { enqueueSchedulingEvent, type SchedulingEventContext } from '../events.ts';
import type { SchedulingSpaces } from '../tenant-db.ts';

/**
 * Consentimento para ofertas de horário com desconto (spec 014, US5; REQ-FIL-040 a 042): por estabelecimento e
 * canal, com o padrão "não". Fica no schema do tenant; o índice global só diz ao próprio consumidor de que
 * negócios são as suas escolhas (REQ-FIL-060).
 */
export type OptinDevice = 'consumer_app' | 'consumer_web';

/** `OfferOptin` do contrato waitlist-idle.openapi.yaml. */
export interface OfferOptinView {
  readonly business_id: string;
  readonly business_name: string;
  readonly channels: readonly OfferChannel[];
}

export interface OptinDeps {
  readonly spaces: SchedulingSpaces;
  readonly ports: Pick<SchedulingPorts, 'tenancy'>;
  readonly released: (tenantId: string) => boolean;
  readonly now?: (() => Date) | undefined;
}

export interface SetOptinsInput {
  readonly consumerId: string;
  readonly businessId: string;
  readonly channels: readonly OfferChannel[];
  readonly textVersion: string;
  readonly device: OptinDevice;
  readonly correlationId: string;
}

const nowOf = (deps: Pick<OptinDeps, 'now'>) => deps.now?.() ?? new Date();

async function activeChannels(db: Kysely<SchedulingTenantDb>, consumerId: string, businessId: string): Promise<OfferChannel[]> {
  const rows = await db
    .selectFrom('scheduling_offer_optin')
    .select('channel')
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('business_id', '=', uuidToBin(businessId))
    .where('opted_out_at', 'is', null)
    .execute();
  return OFFER_CHANNELS.filter((c) => rows.some((r) => r.channel === c));
}

const businessIn = async (deps: OptinDeps, tenantId: string, businessId: string): Promise<BusinessSummaryView | undefined> =>
  (await deps.ports.tenancy.getBusinessesSummary({ tenantId })).find((b) => b.business_id === businessId);

/** Tenants em que o consumidor já agendou: só ali ele pode ser perguntado sobre ofertas. */
async function appointmentTenantsOf(projections: Kysely<SchedulingProjectionsDb>, consumerId: string): Promise<string[]> {
  const rows = await projections.selectFrom('scheduling_consumer_appointments_index').select('tenant_id').distinct().where('consumer_id', '=', uuidToBin(consumerId)).execute();
  return rows.map((r) => binToUuid(r.tenant_id));
}

/** Tenants dos negócios em que o consumidor já escolheu sobre ofertas. */
export async function offerOptinTenantsOf(platform: Kysely<SchedulingGlobalDb>, consumerId: string): Promise<string[]> {
  const rows = await platform.selectFrom('scheduling_offer_optin_index').select('tenant_id').distinct().where('consumer_id', '=', uuidToBin(consumerId)).execute();
  return rows.map((r) => binToUuid(r.tenant_id));
}

async function locate(deps: OptinDeps, consumerId: string, businessId: string): Promise<{ readonly tenantId: string; readonly business: BusinessSummaryView } | null> {
  const known = await deps.spaces.platform
    .selectFrom('scheduling_offer_optin_index')
    .select('tenant_id')
    .where('consumer_id', '=', uuidToBin(consumerId))
    .where('business_id', '=', uuidToBin(businessId))
    .executeTakeFirst();
  for (const tenantId of known ? [binToUuid(known.tenant_id)] : await appointmentTenantsOf(deps.spaces.projections, consumerId)) {
    const business = await businessIn(deps, tenantId, businessId);
    if (business) return { tenantId, business };
  }
  return null;
}

/** Escolhas do consumidor, com os canais ligados, para a seção "Ofertas" do perfil (C18/W20). */
export async function listOfferOptins(deps: OptinDeps, consumerId: string): Promise<OfferOptinView[]> {
  const rows = await deps.spaces.platform.selectFrom('scheduling_offer_optin_index').select(['business_id', 'tenant_id']).where('consumer_id', '=', uuidToBin(consumerId)).execute();
  const views: OfferOptinView[] = [];
  for (const r of rows) {
    const [tenantId, businessId] = [binToUuid(r.tenant_id), binToUuid(r.business_id)];
    if (!deps.released(tenantId)) continue;
    // Sem o nome, a escolha continua na tela: a pessoa precisa conseguir desligar.
    const business = await businessIn(deps, tenantId, businessId).catch(() => undefined);
    views.push({ business_id: businessId, business_name: business?.name ?? 'Estabelecimento', channels: await activeChannels(deps.spaces.tenant(tenantId), consumerId, businessId) });
  }
  return views.sort((a, b) => a.business_name.localeCompare(b.business_name, 'pt-BR'));
}

/** O negócio que pode perguntar na confirmação (C12/W14); nulo em saúde, com a função desligada ou sem agendamento ali. */
export async function offerOptinFor(deps: OptinDeps, consumerId: string, businessId: string): Promise<OfferOptinView | null> {
  const found = await locate(deps, consumerId, businessId);
  if (!found || found.business.health_restrictions || !deps.released(found.tenantId)) return null;
  return { business_id: businessId, business_name: found.business.name ?? 'Estabelecimento', channels: await activeChannels(deps.spaces.tenant(found.tenantId), consumerId, businessId) };
}

/** Deixa ligados exatamente os canais pedidos. Desligar vale sempre; ligar não existe em saúde (REQ-FIL-031). */
export async function setOfferOptins(deps: OptinDeps, input: SetOptinsInput): Promise<OfferOptinView> {
  const found = await locate(deps, input.consumerId, input.businessId);
  if (!found || !deps.released(found.tenantId)) throw new AppError('platform.not_found', 404);
  if (found.business.health_restrictions && input.channels.length > 0) throw new AppError('idle.not_allowed_in_health', 409);
  const { tenantId, business } = found;
  const now = nowOf(deps);
  // O índice vem antes: se o resto falhar, sobra uma linha sem canal ligado, e nunca um consentimento que o perfil não mostra.
  await deps.spaces.platform
    .insertInto('scheduling_offer_optin_index')
    .values({ consumer_id: uuidToBin(input.consumerId), business_id: uuidToBin(input.businessId), tenant_id: uuidToBin(tenantId) })
    .onDuplicateKeyUpdate({ tenant_id: uuidToBin(tenantId) })
    .execute();
  const ctx: SchedulingEventContext = { tenantId, actorType: 'user', actorId: input.consumerId, correlationId: input.correlationId };
  const db = deps.spaces.tenant(tenantId);
  await db.transaction().execute(async (trx) => {
    const on = await activeChannels(trx, input.consumerId, input.businessId);
    for (const channel of input.channels.filter((c) => !on.includes(c))) {
      const fresh = { text_version: input.textVersion, device: input.device, opted_in_at: now, opted_out_at: null };
      await trx
        .insertInto('scheduling_offer_optin')
        .values({ consumer_id: uuidToBin(input.consumerId), business_id: uuidToBin(input.businessId), channel, ...fresh })
        .onDuplicateKeyUpdate(fresh)
        .execute();
      await enqueueSchedulingEvent(trx, 'scheduling.offers_opt_in.granted.v1', { consumer_id: input.consumerId, business_id: input.businessId, channel, text_version: input.textVersion }, ctx);
    }
    await revoke(trx, { consumerId: input.consumerId, businessId: input.businessId, channels: on.filter((c) => !input.channels.includes(c)) }, now, ctx);
  });
  return { business_id: input.businessId, business_name: business.name ?? 'Estabelecimento', channels: await activeChannels(db, input.consumerId, input.businessId) };
}

async function revoke(
  trx: Transaction<SchedulingTenantDb>,
  who: { readonly consumerId: string; readonly businessId: string; readonly channels: readonly OfferChannel[] },
  now: Date,
  ctx: SchedulingEventContext,
): Promise<void> {
  for (const channel of who.channels) {
    const r = await trx
      .updateTable('scheduling_offer_optin')
      .set({ opted_out_at: now })
      .where('consumer_id', '=', uuidToBin(who.consumerId))
      .where('business_id', '=', uuidToBin(who.businessId))
      .where('channel', '=', channel)
      .where('opted_out_at', 'is', null)
      .executeTakeFirst();
    if (r.numUpdatedRows === 0n) continue;
    await enqueueSchedulingEvent(trx, 'scheduling.offers_opt_in.revoked.v1', { consumer_id: who.consumerId, business_id: who.businessId, channel, text_version: null }, ctx);
  }
}

/** Descadastro em um clique, pelo link assinado: vale mesmo com a função desligada e pode ser repetido (REQ-FIL-041). */
export async function unsubscribeOfferOptin(
  deps: Pick<OptinDeps, 'spaces' | 'now'>,
  target: { readonly tenantId: string; readonly consumerId: string; readonly businessId: string; readonly channel: OfferChannel },
  correlationId: string,
): Promise<void> {
  const ctx: SchedulingEventContext = { tenantId: target.tenantId, actorType: 'user', actorId: target.consumerId, correlationId };
  await deps.spaces
    .tenant(target.tenantId)
    .transaction()
    .execute((trx) => revoke(trx, { ...target, channels: [target.channel] }, nowOf(deps), ctx));
}

export const offerOptinConsumerDeactivatedTopology: Topology = {
  exchange: IDENTITY_EXCHANGE,
  queue: 'scheduling.offer_optins.consumer_deactivated',
  bindings: ['identity.consumer.deactivated.v1'],
  dlq: 'scheduling.offer_optins.consumer_deactivated.dlq',
};

/** Conta excluída (LGPD): revoga os consentimentos em todos os negócios e apaga o índice do consumidor. */
export function offerOptinConsumerDeactivatedConsumer(spaces: () => SchedulingSpaces) {
  return {
    topology: offerOptinConsumerDeactivatedTopology,
    async handle(_db: unknown, env: Envelope): Promise<string> {
      const { consumer_id: consumerId } = (env.data ?? {}) as { consumer_id?: unknown };
      if (typeof consumerId !== 'string') return 'ignored';
      const platform: Kysely<SchedulingGlobalDb> = spaces().platform;
      const rows = await platform.selectFrom('scheduling_offer_optin_index').select(['business_id', 'tenant_id']).where('consumer_id', '=', uuidToBin(consumerId)).execute();
      for (const r of rows) {
        const tenantId = binToUuid(r.tenant_id);
        await spaces()
          .tenant(tenantId)
          .transaction()
          .execute((trx) => revoke(trx, { consumerId, businessId: binToUuid(r.business_id), channels: OFFER_CHANNELS }, new Date(), { tenantId, actorType: 'system', actorId: 'system:lgpd', correlationId: env.correlation_id }));
      }
      // Por último: se um tenant falhar, a reentrega ainda sabe quais faltam.
      await platform.deleteFrom('scheduling_offer_optin_index').where('consumer_id', '=', uuidToBin(consumerId)).execute();
      return 'applied';
    },
  };
}
