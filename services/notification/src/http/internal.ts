import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { createLogger } from '@koovela/platform-logger';
import { dispatchStaffNotification, type StaffNotificationKind, type StaffTransport } from '../dispatch/staff.ts';
import { queueMessage } from '../messages/messages.ts';
import type { NotificationSpaces } from '../tenant-db.ts';

const log = createLogger({ service: 'notification', level: 'info' });

const STAFF_KINDS: ReadonlySet<string> = new Set<StaffNotificationKind>([
  'appointment.created',
  'appointment.cancelled',
  'appointment.rescheduled',
  'appointment.professional_changed',
  'appointment.attendance_confirmed',
  'security.alert',
]);

const RequestNotificationSchema = z.object({
  type_code: z.string().min(1).max(128),
  recipient: z.object({
    kind: z.enum(['consumer', 'professional', 'reception', 'owner']),
    id: z.string().uuid(),
  }),
  appointment_id: z.string().uuid().optional(),
  variables: z.record(z.string(), z.unknown()).default({}),
});

export interface InternalNotificationRoutesDeps {
  readonly spaces: NotificationSpaces;
  readonly serviceToken: string | undefined;
  readonly staffTransport?: StaffTransport | undefined;
}

function bearerMatches(authHeader: unknown, expected: string | undefined): boolean {
  if (!expected || typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false;
  const provided = authHeader.slice(7);
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const defaultStaffTransport: StaffTransport = {
  async sendPush(userId) {
    log.info({ user_id: userId }, 'staff push enfileirado (transporte padrão)');
  },
  async publishSse(tenantId, branchId, event) {
    log.info({ tenant_id: tenantId, branch_id: branchId, kind: event.kind }, 'staff sse publicado (transporte padrão)');
  },
};

/**
 * `POST /v1/internal/notifications` (spec 011, contrato OpenAPI):
 * - Autenticação interna por Bearer token (falha fechada se ausente/inválido).
 * - Exige `Idempotency-Key` e `X-Tenant-Id`.
 * - Para destinatários de equipe (`professional`, `reception`, `owner`), aciona `dispatchStaffNotification`.
 * - Para `consumer`, enfileira em `notification_message` de forma idempotente pela `Idempotency-Key`.
 */
export function registerInternalRoutes(app: FastifyInstance, deps: InternalNotificationRoutesDeps): void {
  const transport = deps.staffTransport ?? defaultStaffTransport;

  app.post('/v1/internal/notifications', async (request, reply) => {
    if (!bearerMatches(request.headers.authorization, deps.serviceToken)) {
      throw new AppError('platform.unauthorized', 401);
    }

    const idempotencyKey = request.headers['idempotency-key'];
    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
      return reply.code(400).send({ error: 'missing_idempotency_key' });
    }

    const tenantId = request.headers['x-tenant-id'];
    if (typeof tenantId !== 'string' || !/^[0-9a-f-]{36}$/i.test(tenantId)) {
      return reply.code(400).send({ error: 'missing_tenant_id' });
    }

    const parsed = RequestNotificationSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_notification', details: parsed.error.flatten() });
    }

    const { type_code: typeCode, recipient, appointment_id: appointmentId, variables } = parsed.data;

    if (recipient.kind !== 'consumer') {
      const kind: StaffNotificationKind = STAFF_KINDS.has(typeCode) ? (typeCode as StaffNotificationKind) : 'appointment.created';
      const branchId = typeof variables.branch_id === 'string' && variables.branch_id ? variables.branch_id : tenantId;
      const title = typeof variables.title === 'string' && variables.title ? variables.title : typeCode;
      const body = typeof variables.body === 'string' ? variables.body : '';
      const pushToken = typeof variables.push_token === 'string' && variables.push_token ? variables.push_token : undefined;

      const result = await dispatchStaffNotification(
        {
          tenantId,
          branchId,
          ...(appointmentId ? { appointmentId } : {}),
          kind,
          title,
          body,
          targets: [
            {
              userId: recipient.id,
              role: recipient.kind,
              ...(pushToken ? { pushToken } : {}),
            },
          ],
        },
        transport,
      );

      return reply.code(202).send({
        accepted: true,
        dispatched: 'staff',
        push_sent_to: result.pushSentTo,
        sse_broadcasted: result.sseBroadcasted,
      });
    }

    const tdb = deps.spaces.tenant(tenantId);
    await queueMessage(tdb, {
      key: idempotencyKey.trim(),
      typeCode,
      consumerId: recipient.id,
      ...(appointmentId ? { appointmentId } : {}),
      context: variables,
    });

    return reply.code(202).send({
      accepted: true,
      dispatched: 'consumer',
      queued: true,
    });
  });
}
