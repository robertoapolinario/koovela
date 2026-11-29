import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { trustedActor, type ActorContext } from '@koovela/platform-tenancy';
import { parseWith, problemHandler } from './problem.ts';

/**
 * Autosserviço sobre conta e sessões (spec 003, T081; REQ-IDN-070/071/072):
 *   - `GET /v1/me/sessions` e `DELETE /v1/me/sessions/{id}` (consumidor e equipe): aparelhos
 *     conectados, com nome do aparelho e país (`CF-IPCountry`), e encerramento de uma sessão;
 *   - `POST /v1/consumer/me/deletion/otp` e `POST /v1/consumer/me/deletion`: exclusão com OTP;
 *   - `POST /v1/consumer/me/phone` e `POST /v1/consumer/me/phone/confirm`: troca de número.
 */
export interface SessionItem {
  readonly session_id: string;
  readonly surface: string;
  readonly device_name: string | null;
  readonly country: string | null;
  readonly last_used_at: string;
  readonly current: boolean;
}

export interface MeService {
  sessions(actor: ActorContext): Promise<SessionItem[]>;
  revoke(actor: ActorContext, sessionId: string): Promise<void>;
  deletionOtp(consumerId: string, ip: string): Promise<{ challenge_id: string; resend_after_seconds: number }>;
  deleteAccount(consumerId: string, i: { challengeId: string; code: string; acknowledgeFutureAppointments?: boolean | undefined; channel: 'app' | 'web' }): Promise<{ request_id: string }>;
  startPhoneChange(consumerId: string, i: { newPhone: string; ip: string }): Promise<{ old_challenge_id: string; new_challenge_id: string; resend_after_seconds: number }>;
  confirmPhoneChange(consumerId: string, i: { newChallengeId: string; newCode: string; oldChallengeId?: string | undefined; oldCode?: string | undefined; birthDate?: string | undefined }): Promise<void>;
}

const uuid = z.uuid();
const code = z.string().regex(/^[0-9]{6}$/);
const deletionBody = z.strictObject({ challenge_id: uuid, code, acknowledge_future_appointments: z.boolean().optional() });
const phoneBody = z.strictObject({ phone: z.string().min(8).max(20) });
const phoneConfirmBody = z.strictObject({ new_challenge_id: uuid, new_code: code, old_challenge_id: uuid.optional(), old_code: code.optional(), birth_date: z.iso.date().optional() });

const ipOf = (req: FastifyRequest) => {
  const h = req.headers['x-koovela-client-ip'];
  return typeof h === 'string' && /^[0-9a-f.:]{3,45}$/i.test(h) ? h : req.ip;
};

export async function meRoutes(app: FastifyInstance, opts: { readonly service: MeService; readonly gatewayToken: () => string | undefined }): Promise<void> {
  problemHandler(app);
  const actor = (req: FastifyRequest, kinds: readonly string[] = ['consumer', 'staff', 'platform_admin']) => {
    const a = trustedActor(req.headers, opts.gatewayToken());
    if (!a || !kinds.includes(a.kind)) throw new AppError('identity.token_invalid', 401);
    return a;
  };
  app.get('/v1/me/sessions', async (req, reply) => {
    void reply.header('cache-control', 'no-store');
    return { items: await opts.service.sessions(actor(req)) };
  });
  app.delete<{ Params: { session_id: string } }>('/v1/me/sessions/:session_id', async (req, reply) => {
    await opts.service.revoke(actor(req), parseWith(uuid, req.params.session_id, '/path/session_id'));
    return reply.status(204).send();
  });
  app.post('/v1/consumer/me/deletion/otp', async (req, reply) => {
    const a = actor(req, ['consumer']);
    void reply.header('cache-control', 'no-store');
    return reply.status(202).send(await opts.service.deletionOtp(a.subject_id, ipOf(req)));
  });
  app.post('/v1/consumer/me/deletion', async (req, reply) => {
    const a = actor(req, ['consumer']);
    const b = parseWith(deletionBody, req.body, '/body');
    const surface = req.headers.origin ? 'web' : 'app';
    await opts.service.deleteAccount(a.subject_id, { challengeId: b.challenge_id, code: b.code, acknowledgeFutureAppointments: b.acknowledge_future_appointments, channel: surface });
    return reply.status(202).send();
  });
  app.post('/v1/consumer/me/phone', async (req, reply) => {
    const a = actor(req, ['consumer']);
    const b = parseWith(phoneBody, req.body, '/body');
    return reply.status(202).send(await opts.service.startPhoneChange(a.subject_id, { newPhone: b.phone, ip: ipOf(req) }));
  });
  app.post('/v1/consumer/me/phone/confirm', async (req, reply) => {
    const a = actor(req, ['consumer']);
    const b = parseWith(phoneConfirmBody, req.body, '/body');
    await opts.service.confirmPhoneChange(a.subject_id, { newChallengeId: b.new_challenge_id, newCode: b.new_code, oldChallengeId: b.old_challenge_id, oldCode: b.old_code, birthDate: b.birth_date });
    return reply.status(204).send();
  });
}
