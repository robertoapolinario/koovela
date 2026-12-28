import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import type { TeamCaller } from '../../http/caller.ts';
import { parseWith } from '../../http/problem.ts';
import type { CareConsentService, RequestMeta } from '../consent/consent.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const decideConsumerSchema = z.strictObject({
  decision: z.enum(['grant', 'refuse', 'revoke']),
  text_version: z.string().min(1).max(32),
  channel: z.enum(['app', 'web']).default('web'),
});

const decideLinkSchema = z.strictObject({
  decision: z.enum(['grant', 'refuse']),
  text_version: z.string().min(1).max(32),
});

const settingsQuerySchema = z.strictObject({
  business_id: z.uuid().optional(),
});

const setSettingsSchema = z.strictObject({
  business_id: z.uuid().optional(),
  notes_enabled: z.boolean().optional(),
  template_set_id: z.uuid().nullable().optional(),
});

const statusQuerySchema = z.strictObject({
  consumer_id: z.uuid(),
  business_id: z.uuid().optional(),
});

const requestConsentSchema = z.strictObject({
  consumer_id: z.uuid(),
  business_id: z.uuid().optional(),
  channel: z.enum(['notice_link', 'counter_otp']),
});

const confirmOtpSchema = z.strictObject({
  code: z.string().regex(/^\d{6}$/),
});

const internalLinkSchema = z.strictObject({
  request_id: z.uuid(),
});

function metaOf(req: FastifyRequest): RequestMeta {
  const ipRaw = req.headers['x-koovela-client-ip'];
  const uaRaw = req.headers['user-agent'];
  const requestId = UUID.test(req.id) ? req.id : newId();
  const corr = req.headers[CORRELATION_HEADER];
  return {
    ip: typeof ipRaw === 'string' && isIP(ipRaw) ? ipRaw : req.ip,
    userAgent: typeof uaRaw === 'string' ? uaRaw.slice(0, 256) : undefined,
    requestId,
    correlationId: typeof corr === 'string' && UUID.test(corr) ? corr : requestId,
  };
}

export interface CareConsentRouteDeps {
  readonly service: CareConsentService;
  readonly consumerCaller: (req: FastifyRequest) => string;
  readonly teamCaller: (req: FastifyRequest) => TeamCaller;
  readonly requireService: (req: FastifyRequest) => void;
}

/** Rotas US1 da spec 020: consentimento destacado do consumidor, link de uso único, balcão OTP e configuração. */
export function registerCareConsentRoutes(app: FastifyInstance, deps: CareConsentRouteDeps): void {
  const noStore = (reply: FastifyReply) => void reply.header('cache-control', 'no-store');

  app.get('/v1/consumer/care-consents', async (req, reply) => {
    noStore(reply);
    return deps.service.listMyConsents(deps.consumerCaller(req));
  });

  app.put<{ Params: { business_id: string } }>('/v1/consumer/care-consents/:business_id', async (req, reply) => {
    noStore(reply);
    const consumerId = deps.consumerCaller(req);
    const { business_id } = parseWith(z.strictObject({ business_id: z.uuid() }), req.params, '/path');
    const body = parseWith(decideConsumerSchema, req.body, '/body');
    return deps.service.decideAsConsumer(
      consumerId,
      business_id,
      { decision: body.decision, textVersion: body.text_version, channel: body.channel },
      metaOf(req),
    );
  });

  app.get<{ Params: { token: string } }>('/v1/a/care-consent/:token', async (req, reply) => {
    noStore(reply);
    const { token } = parseWith(z.strictObject({ token: z.string().min(16).max(128) }), req.params, '/path');
    const view = await deps.service.openLink(token);
    if (!view) throw new AppError('care.consent_link_not_found', 404);
    return view;
  });

  app.post<{ Params: { token: string } }>('/v1/a/care-consent/:token/decision', async (req, reply) => {
    noStore(reply);
    const { token } = parseWith(z.strictObject({ token: z.string().min(16).max(128) }), req.params, '/path');
    const body = parseWith(decideLinkSchema, req.body, '/body');
    return deps.service.decideByLink(token, { decision: body.decision, textVersion: body.text_version }, metaOf(req));
  });

  app.get('/v1/tenant/care/settings', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const q = parseWith(settingsQuerySchema, req.query, '/query');
    return deps.service.getSettings(caller, q.business_id);
  });

  app.put('/v1/tenant/care/settings', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const body = parseWith(setSettingsSchema, req.body, '/body');
    return deps.service.setSettings(
      caller,
      { businessId: body.business_id, notesEnabled: body.notes_enabled, templateSetId: body.template_set_id },
      metaOf(req),
    );
  });

  app.get('/v1/tenant/care/consent-requests', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const q = parseWith(statusQuerySchema, req.query, '/query');
    return deps.service.getConsumerStatus(caller, q.consumer_id, q.business_id);
  });

  app.post('/v1/tenant/care/consent-requests', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const body = parseWith(requestConsentSchema, req.body, '/body');
    const res = await deps.service.requestConsent(
      caller,
      { consumerId: body.consumer_id, businessId: body.business_id, channel: body.channel },
      metaOf(req),
    );
    return reply.status(202).send(res);
  });

  app.post<{ Params: { request_id: string } }>('/v1/tenant/care/consent-requests/:request_id/otp', async (req, reply) => {
    noStore(reply);
    const caller = deps.teamCaller(req);
    const { request_id } = parseWith(z.strictObject({ request_id: z.uuid() }), req.params, '/path');
    const body = parseWith(confirmOtpSchema, req.body, '/body');
    return deps.service.confirmCounterOtp(caller, request_id, body.code, metaOf(req));
  });

  app.post('/v1/internal/engagement/care-consents/link', async (req, reply) => {
    noStore(reply);
    deps.requireService(req);
    const body = parseWith(internalLinkSchema, req.body, '/body');
    const tenantHeader = parseWith(z.uuid(), req.headers['x-tenant-id'], '/headers/x-tenant-id');
    const out = await deps.service.issueSingleUseLink(tenantHeader, body.request_id);
    if (!out) throw new AppError('care.consent_link_not_found', 404);
    return out;
  });
}
