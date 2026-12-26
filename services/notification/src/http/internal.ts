import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { NotificationDispatcher } from '../dispatch/dispatch.ts';

const InternalDispatchSchema = z.object({
  eventId: z.string().min(1),
  tenantId: z.string().min(1),
  recipientId: z.string().min(1),
  typeCode: z.string().min(1),
  appointmentId: z.string().min(1).optional(),
  expectedState: z.string().min(1).optional(),
  variables: z.object({
    consumerName: z.string().optional(),
    businessName: z.string().optional(),
    serviceName: z.string().optional(),
    dateTime: z.string().optional(),
    manageUrl: z.string().url().optional(),
    extraText: z.string().max(160).optional(),
  }),
  destinations: z.object({
    pushTokens: z.array(z.string()).optional(),
    sms: z.string().optional(),
    email: z.string().email().optional(),
    emailVerified: z.boolean().optional(),
    whatsapp: z.string().optional(),
  }),
  hasApp: z.boolean().optional(),
});

export function registerInternalRoutes(app: FastifyInstance, dispatcher: NotificationDispatcher): void {
  app.post('/v1/internal/notifications', async (request, reply) => {
    const parsed = InternalDispatchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'invalid_payload', details: parsed.error.flatten() });
    }
    const data = parsed.data;
    const result = await dispatcher.dispatch({
      eventId: data.eventId,
      tenantId: data.tenantId,
      recipientId: data.recipientId,
      typeCode: data.typeCode,
      ...(data.appointmentId ? { appointmentId: data.appointmentId } : {}),
      ...(data.expectedState ? { expectedState: data.expectedState } : {}),
      variables: {
        ...(data.variables.consumerName ? { consumerName: data.variables.consumerName } : {}),
        ...(data.variables.businessName ? { businessName: data.variables.businessName } : {}),
        ...(data.variables.serviceName ? { serviceName: data.variables.serviceName } : {}),
        ...(data.variables.dateTime ? { dateTime: data.variables.dateTime } : {}),
        ...(data.variables.manageUrl ? { manageUrl: data.variables.manageUrl } : {}),
        ...(data.variables.extraText ? { extraText: data.variables.extraText } : {}),
      },
      destinations: {
        ...(data.destinations.pushTokens ? { pushTokens: data.destinations.pushTokens } : {}),
        ...(data.destinations.sms ? { sms: data.destinations.sms } : {}),
        ...(data.destinations.email ? { email: data.destinations.email } : {}),
        ...(data.destinations.emailVerified !== undefined ? { emailVerified: data.destinations.emailVerified } : {}),
        ...(data.destinations.whatsapp ? { whatsapp: data.destinations.whatsapp } : {}),
      },
      ...(data.hasApp !== undefined ? { hasApp: data.hasApp } : {}),
    });
    return reply.code(202).send(result);
  });
}
