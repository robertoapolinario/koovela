import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ManageLinkStore } from '../manage-link/manage-link.js';
import { ManageLinkActions } from '../manage-link/actions.js';

const ManageOtpSchema = z.object({
  action: z.enum(['reschedule', 'cancel']),
  otpVerified: z.boolean(),
});

export function registerManageLinkRoutes(app: FastifyInstance, store: ManageLinkStore): void {
  const actions = new ManageLinkActions(store);

  app.get<{ Params: { token: string } }>('/v1/a/:token', async (request, reply) => {
    const record = store.validate(request.params.token);
    if (!record) return reply.code(404).send({ error: 'link_not_found_or_expired' });
    return reply.code(200).send({ appointmentId: record.appointmentId, expiresAt: record.expiresAt.toISOString() });
  });

  app.post<{ Params: { token: string } }>('/v1/a/:token/confirm', async (request, reply) => {
    const confirmation = actions.confirmAttendance(request.params.token, 'manage_link');
    if (!confirmation) return reply.code(404).send({ error: 'link_not_found_or_expired' });
    return reply.code(200).send({ confirmed: true, appointmentId: confirmation.appointmentId });
  });

  app.post<{ Params: { token: string } }>('/v1/a/:token/manage', async (request, reply) => {
    const parsed = ManageOtpSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: 'invalid_payload' });
    const result = actions.manageWithOtp(request.params.token, parsed.data.action, parsed.data.otpVerified);
    if (!result.ok) return reply.code(result.status).send({ error: result.status === 401 ? 'otp_required' : 'link_not_found_or_expired' });
    return reply.code(200).send(result);
  });
}
