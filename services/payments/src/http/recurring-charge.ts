import { randomUUID } from 'node:crypto';
import { AppError } from '@koovela/platform-errors';
import { PspUnavailableError } from '@koovela/platform-payments';
import { TENANT_HEADER } from '@koovela/platform-tenancy';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  chargeRecurringOccurrence,
  recurringChargeKey,
  type RecurringChargeDeps,
} from '../checkout/recurring-charge.ts';
import { checkoutTotal } from '../metrics.ts';
import { parse, requireService } from './internal.ts';

export interface RecurringChargeRouteOptions extends RecurringChargeDeps {
  readonly serviceToken: () => string | undefined;
  readonly isPaymentsEnabled?: ((tenantId?: string) => boolean) | undefined;
  readonly isCheckoutKillActive?: ((tenantId?: string) => boolean) | undefined;
}

const chargeParams = z.object({ appointment_id: z.uuid() });
const chargeBody = z.strictObject({ saved_card_id: z.string().min(1).max(64), series_id: z.uuid() });

/** `createRecurringCharge` (012 → 013, T088): cobrança do sinal de uma ocorrência de série. */
export function registerRecurringChargeRoute(app: FastifyInstance, opts: RecurringChargeRouteOptions): void {
  app.post('/v1/internal/payments/appointments/:appointment_id/recurring-charge', async (req, reply) => {
    requireService(req, opts.serviceToken());
    const tenantId = parse(z.uuid(), req.headers[TENANT_HEADER]);
    const { appointment_id: appointmentId } = parse(chargeParams, req.params);
    parse(z.literal(recurringChargeKey(appointmentId)), req.headers['idempotency-key']);
    const body = parse(chargeBody, req.body);

    if (opts.isPaymentsEnabled && !opts.isPaymentsEnabled(tenantId)) throw new AppError('payments.disabled', 403);
    if (opts.isCheckoutKillActive?.(tenantId)) throw new AppError('payments.psp_unavailable', 503);

    // A auditoria só aceita uuid: um cabeçalho fora do formato não pode derrubar a resposta depois da cobrança.
    const uuidOr = (value: unknown, fallback: string) => z.uuid().safeParse(value).data ?? fallback;
    const requestId = uuidOr(req.headers['x-request-id'], uuidOr(req.id, randomUUID()));
    try {
      const result = await chargeRecurringOccurrence(opts, {
        tenantId,
        appointmentId,
        savedCardId: body.saved_card_id,
        seriesId: body.series_id,
        ip: req.ip,
        requestId,
        correlationId: uuidOr(req.headers['x-correlation-id'], requestId),
      });
      if (!result.replayed) checkoutTotal.add(1, { method: 'card', result: result.state });
      return reply
        .status(201)
        .send({ payment_id: result.payment_id, state: result.state, method: result.method, amount: result.amount });
    } catch (err) {
      checkoutTotal.add(1, { method: 'card', result: 'error' });
      if (err instanceof PspUnavailableError) throw new AppError('payments.psp_unavailable', 503);
      throw err;
    }
  });
}
