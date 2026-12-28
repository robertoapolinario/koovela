import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { NotificationPorts } from '../clients/ports.ts';
import { ManageLinkActions } from '../manage-link/actions.ts';
import type { DbManageLinkStore, ManageLinkView } from '../manage-link/db-manage-link.ts';
import type { ManageLinkStore } from '../manage-link/manage-link.ts';
import { parseWith } from './problem.ts';

const ManageOtpSchema = z.object({
  action: z.enum(['reschedule', 'cancel']),
  otpVerified: z.boolean(),
});

const ConfirmSchema = z.object({ channel: z.enum(['web_link', 'app_link']).default('web_link') }).default({ channel: 'web_link' });

const CancelWithOtpSchema = z.object({
  otp_challenge_id: z.string().uuid(),
  code: z.string().trim().min(4).max(12),
  reason: z.string().max(500).nullable().optional(),
});

const RescheduleWithOtpSchema = z.object({
  otp_challenge_id: z.string().uuid(),
  code: z.string().trim().min(4).max(12),
  start: z.iso.datetime({ offset: true }),
});

/** O que a tela W30 mostra do agendamento. */
export interface LinkedAppointment {
  readonly business_name: string | null;
  readonly branch_name: string | null;
  /** `null` para serviço de saúde ou discreto: o link abre sem login (REQ-NOT-033). */
  readonly service_name: string | null;
  readonly starts_at: string;
  readonly timezone: string;
  readonly state: string;
  /** Falsos até existirem o OTP e os comandos da 009 neste endereço; a tela esconde os botões. */
  readonly can_reschedule: boolean;
  readonly can_cancel: boolean;
}
export type DescribeAppointment = (link: ManageLinkView) => Promise<LinkedAppointment | null>;

const linkNotFound = () => new AppError('notification.manage_link_not_found', 404);

/**
 * Link de gestão no endereço do contrato (REQ-NOT-020/021/022/023).
 * Confirmar presença dispensa OTP; remarcar e cancelar exigem código verificado pela `003` (`identity`)
 * antes de chamar os comandos da `009` (`scheduling`). Sem código válido, nada muda no agendamento.
 */
export function registerAppointmentLinkRoutes(
  app: FastifyInstance,
  links: DbManageLinkStore,
  describe?: DescribeAppointment,
  ports?: () => NotificationPorts,
): void {
  app.get<{ Params: { token: string } }>('/v1/a/:token', async (req, reply) => {
    const link = await links.open(req.params.token);
    if (!link) throw linkNotFound();
    void reply.header('cache-control', 'no-store');
    return {
      appointment_id: link.appointmentId,
      expires_at: link.expiresAt.toISOString(),
      attendance_confirmed: await links.isAttendanceConfirmed(link),
      ...((await describe?.(link)) ?? {}),
    };
  });

  app.post<{ Params: { token: string } }>('/v1/a/:token/confirm-attendance', async (req) => {
    const { channel } = parseWith(ConfirmSchema, req.body ?? undefined, '/body');
    const c = await links.confirmAttendance(req.params.token, channel);
    if (!c) throw linkNotFound();
    return { appointment_id: c.appointmentId, attendance_confirmed: true, confirmed_at: c.confirmedAt.toISOString() };
  });

  app.post<{ Params: { token: string } }>('/v1/a/:token/otp/request', async (req, reply) => {
    const link = await links.open(req.params.token);
    if (!link) throw linkNotFound();
    const p = ports?.();
    if (!p?.requestManageOtp) {
      throw new AppError('notification.otp_unavailable', 503);
    }
    const clientIpHeader = req.headers['x-koovela-client-ip'];
    const clientIp = typeof clientIpHeader === 'string' && clientIpHeader.trim() ? clientIpHeader.trim() : req.ip;
    const issued = await p.requestManageOtp({ consumerId: link.consumerId, ip: clientIp });
    return reply.status(201).send(issued);
  });

  const requireVerifiedOtp = async (token: string, challengeId: string, otpCode: string) => {
    const link = await links.open(token);
    if (!link) throw linkNotFound();
    const p = ports?.();
    if (!p?.verifyManageOtp) {
      throw new AppError('notification.otp_unavailable', 503);
    }
    const result = await p.verifyManageOtp({
      challengeId,
      consumerId: link.consumerId,
      code: otpCode,
    });
    if (!result.verified) {
      throw new AppError('notification.otp_invalid', 401);
    }
    return { link, ports: p };
  };

  app.post<{ Params: { token: string } }>('/v1/a/:token/cancel', async (req) => {
    const body = parseWith(CancelWithOtpSchema, req.body, '/body');
    const { link, ports: p } = await requireVerifiedOtp(req.params.token, body.otp_challenge_id, body.code);
    if (!p.cancelAppointment) {
      throw new AppError('notification.scheduling_unavailable', 503);
    }
    return p.cancelAppointment({
      tenantId: link.tenantId,
      appointmentId: link.appointmentId,
      consumerId: link.consumerId,
      reason: body.reason ?? null,
    });
  });

  app.post<{ Params: { token: string } }>('/v1/a/:token/reschedule', async (req) => {
    const body = parseWith(RescheduleWithOtpSchema, req.body, '/body');
    const { link, ports: p } = await requireVerifiedOtp(req.params.token, body.otp_challenge_id, body.code);
    if (!p.rescheduleAppointment) {
      throw new AppError('notification.scheduling_unavailable', 503);
    }
    return p.rescheduleAppointment({
      tenantId: link.tenantId,
      appointmentId: link.appointmentId,
      consumerId: link.consumerId,
      startsAt: body.start,
    });
  });
}

/** Endereços anteriores ao contrato, mantidos só pelo teste T025. O domínio não os registra. */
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
