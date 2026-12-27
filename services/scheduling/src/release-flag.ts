import { loadKeys } from '@koovela/platform-config';
import { redisSnapshotSource, ServerFlags } from '@koovela/platform-flags';
import { sharedRedis } from './redis.ts';

let sharedFlags: ServerFlags | undefined;
let started = false;
let firstLoad: Promise<void> = Promise.resolve();

function getFlags(): ServerFlags | undefined {
  if (!started) {
    started = true;
    firstLoad = sharedRedis()
      .then(async (redis) => {
        sharedFlags = new ServerFlags(
          redisSnapshotSource(redis as never, String(loadKeys(['KOOVELA_ENV']).KOOVELA_ENV)),
          { pollMs: 30_000 },
        );
        sharedFlags.start();
        await sharedFlags.refresh();
      })
      .catch(() => undefined);
  }
  return sharedFlags;
}

/**
 * Espera a primeira leitura do snapshot. No `workers`, um evento pode chegar antes dela, e uma flag ainda
 * não lida pareceria desligada. Com o Redis fora, segue com o valor seguro.
 */
export async function flagsLoaded(): Promise<void> {
  getFlags();
  await firstLoad;
}

/**
 * Flag de liberação da spec 008 (`scheduling.engine`), avaliada no servidor a partir do mesmo
 * snapshot no Redis que a borda usa (T004/T053). Até o snapshot chegar, vale `false` (segura).
 */
export function releaseFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) => getFlags()?.isEnabled('scheduling.engine', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}

/**
 * Flag de liberação da spec 009 (`scheduling.appointments`), avaliada no servidor a partir do mesmo
 * snapshot no Redis que a borda usa (T003). Até o snapshot chegar, vale `false` (segura).
 */
export function releaseAppointmentsFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) =>
    getFlags()?.isEnabled('scheduling.appointments', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}

/**
 * Flag de liberação da spec 013 (`scheduling.series`), avaliada no servidor a partir do mesmo
 * snapshot no Redis que a borda usa (T038). Até o snapshot chegar, vale `false` (segura).
 */
export function releaseSeriesFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) => getFlags()?.isEnabled('scheduling.series', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}

/**
 * Flag de liberação da spec 010 (`scheduling.policy`), avaliada no servidor a partir do mesmo snapshot no
 * Redis que a borda usa (T028 da 012: porta de política em produção). Até o snapshot chegar, vale `false`.
 */
export function releasePolicyFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) => getFlags()?.isEnabled('scheduling.policy', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}

/**
 * Flag de liberação da spec 012 (`payments.enabled`): sem ela, o agendamento não exige sinal (T028).
 * Até o snapshot chegar, vale `false` (segura).
 */
export function releasePaymentsFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) => getFlags()?.isEnabled('payments.enabled', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}

/**
 * Flag de liberação da fila de espera (spec 014, `scheduling.waitlist`), avaliada no servidor a partir do mesmo
 * snapshot no Redis que a borda usa (T043). Até o snapshot chegar, vale `false` (segura).
 */
export function releaseWaitlistFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) => getFlags()?.isEnabled('scheduling.waitlist', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}

/**
 * Flag do horário ocioso e das ofertas com desconto (spec 014, `scheduling.idle`), avaliada no servidor a partir do
 * mesmo snapshot no Redis que a borda usa (T043). Até o snapshot chegar, vale `false` (segura).
 */
export function releaseIdleFromSnapshot(): (ctx: { readonly tenantId?: string | undefined }) => boolean {
  getFlags();
  return (ctx) => getFlags()?.isEnabled('scheduling.idle', ctx.tenantId ? { tenantId: ctx.tenantId } : {}) ?? false;
}
