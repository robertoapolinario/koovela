import { record } from '@koovela/platform-audit';
import { AppError } from '@koovela/platform-errors';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import type { Spaces } from '../tenant-db.ts';
import { DOMAIN } from '../domain.ts';
import { publishEvent } from '../business/context.ts';
import { checkSlug } from './registry.ts';
import { publicUrls, type Purger } from '../business/purge.ts';

/**
 * Troca de slug publicado pelo Suporte ou SRE (spec 005, T039; REQ-NEG-041/042; SC-003), com
 * justificativa e trilha: "trocar" (o antigo vira `redirect` para o novo, 301 para sempre) ou
 * "retirar e bloquear" (marca de terceiro ou ofensa: o antigo vira `blocked`, sem redirecionar e sem
 * reúso). O novo slug nasce `active`. Evento `tenancy.slug.changed.v1` atualiza a projeção e o cache.
 */
export interface SupportActor {
  readonly accountId: string;
  readonly profile: 'support' | 'sre';
  readonly ip: string;
  readonly requestId: string;
  readonly correlationId: string;
}

export async function supportChangeSlug(
  deps: { readonly spaces: Spaces; readonly purge?: Purger | undefined; readonly now?: () => Date },
  actor: SupportActor,
  input: { readonly oldSlug: string; readonly newSlug: string; readonly justification: string; readonly blockOld?: boolean },
): Promise<{ old_slug: string; new_slug: string; old_state: 'redirect' | 'blocked' }> {
  if (input.justification.trim().length < 10) throw new AppError('tenancy.justification_required', 422);
  const platform = deps.spaces.platform;
  const old = await platform.selectFrom('tenancy_slug_registry').selectAll().where('slug', '=', input.oldSlug).executeTakeFirst();
  if (!old?.business_id || old.state !== 'active') throw new AppError('platform.not_found', 404);
  const avail = await checkSlug(platform, input.newSlug);
  if (!avail.available) throw new AppError(avail.reason === 'taken' ? 'tenancy.slug_taken' : 'tenancy.slug_invalid', avail.reason === 'taken' ? 409 : 422, { vars: { reason: avail.reason ?? '', suggestions: avail.suggestions.join(', ') } });
  const now = deps.now?.() ?? new Date();
  const tenantId = binToUuid(old.tenant_id);
  const businessId = binToUuid(old.business_id);
  const oldState = input.blockOld ? 'blocked' : 'redirect';
  await platform.transaction().execute(async (trx) => {
    await trx.insertInto('tenancy_slug_registry').values({ slug: input.newSlug, tenant_id: old.tenant_id, business_id: old.business_id, state: 'active', redirect_to: null, changed_by: uuidToBin(actor.accountId), change_reason: input.justification, changed_at: now }).execute();
    await trx
      .updateTable('tenancy_slug_registry')
      .set({ state: oldState, redirect_to: input.blockOld ? null : input.newSlug, changed_by: uuidToBin(actor.accountId), change_reason: input.justification, changed_at: now })
      .where('slug', '=', input.oldSlug)
      .execute();
    // Slugs que já redirecionavam para o antigo passam a apontar direto para o novo (sem cadeia de 301).
    if (!input.blockOld) await trx.updateTable('tenancy_slug_registry').set({ redirect_to: input.newSlug }).where('redirect_to', '=', input.oldSlug).execute();
    await record(trx as never, DOMAIN, {
      category: 'support',
      action: 'slug.change_by_support',
      result: 'allowed',
      actor: { id: actor.accountId, profile: actor.profile },
      tenantId,
      target: { type: 'business', id: businessId },
      justification: input.justification,
      ip: actor.ip,
      requestId: actor.requestId,
      correlationId: actor.correlationId,
      details: { old_slug: input.oldSlug, new_slug: input.newSlug, old_state: oldState },
    });
  });
  const tenant = deps.spaces.tenant(tenantId);
  await tenant.transaction().execute(async (trx) => {
    await trx.updateTable('tenancy_business').set({ slug: input.newSlug, updated_at: now }).where('business_id', '=', uuidToBin(businessId)).execute();
    await publishEvent(trx, 'tenancy.slug.changed.v1', { business_id: businessId, old_slug: input.oldSlug, new_slug: input.newSlug, old_state: oldState }, { tenantId, correlationId: actor.correlationId, accountId: actor.accountId });
  });
  await deps.purge?.([...publicUrls(input.oldSlug), ...publicUrls(input.newSlug)]);
  return { old_slug: input.oldSlug, new_slug: input.newSlug, old_state: oldState };
}
