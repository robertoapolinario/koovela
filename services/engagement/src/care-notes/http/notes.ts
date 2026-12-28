import { isIP } from 'node:net';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { newId } from '@koovela/platform-outbox';
import { CORRELATION_HEADER } from '@koovela/platform-otel';
import type { TeamCaller } from '../../http/caller.ts';
import { parseWith } from '../../http/problem.ts';
import type { RequestMeta } from '../consent/consent.ts';
import type { CareNotesService } from '../notes/notes.ts';
import { CARE_NOTE_PHOTO_BODY_LIMIT } from '../photos/photos.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createNoteSchema = z.strictObject({
  body: z.string().min(1).max(5000),
  template_id: z.string().max(64).nullable().optional(),
  photo_upload_ids: z.array(z.uuid()).max(5).optional(),
});

const editNoteSchema = z.strictObject({
  body: z.string().min(1).max(5000),
});

const uploadPhotoSchema = z.strictObject({
  content_base64: z.string().min(1),
  content_type: z.enum(['image/jpeg', 'image/png', 'image/webp']).optional(),
});

const bizQuerySchema = z.strictObject({
  business_id: z.uuid().optional(),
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

export interface CareNoteRouteDeps {
  readonly service: CareNotesService;
  readonly consumerCaller: (req: FastifyRequest) => string;
  readonly teamCaller: (req: FastifyRequest) => Promise<TeamCaller>;
}

/** Rotas US2 da spec 020: anotações, versões, adendos, modelos e fotos (Cache-Control: no-store). */
export function registerCareNoteRoutes(app: FastifyInstance, deps: CareNoteRouteDeps): void {
  const noStore = (reply: FastifyReply) => void reply.header('cache-control', 'no-store');

  app.get('/v1/consumer/care-notes', async (req, reply) => {
    noStore(reply);
    const consumerId = deps.consumerCaller(req);
    const q = parseWith(bizQuerySchema, req.query, '/query');
    return deps.service.listMyNotes(consumerId, q.business_id, metaOf(req));
  });

  app.get('/v1/tenant/care/templates', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const q = parseWith(bizQuerySchema, req.query, '/query');
    return deps.service.listTemplates(caller, q.business_id);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/care-notes', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { appointment_id } = parseWith(z.strictObject({ appointment_id: z.uuid() }), req.params, '/path');
    const body = parseWith(createNoteSchema, req.body, '/body');
    const note = await deps.service.createNote(
      caller,
      appointment_id,
      { body: body.body, templateId: body.template_id, photoUploadIds: body.photo_upload_ids },
      metaOf(req),
    );
    return reply.status(201).send(note);
  });

  app.post<{ Params: { appointment_id: string } }>('/v1/tenant/appointments/:appointment_id/care-note-photos', { bodyLimit: CARE_NOTE_PHOTO_BODY_LIMIT }, async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { appointment_id } = parseWith(z.strictObject({ appointment_id: z.uuid() }), req.params, '/path');
    const body = parseWith(uploadPhotoSchema, req.body, '/body');
    const rawBytes = Buffer.from(body.content_base64, 'base64');
    const photo = await deps.service.uploadPhoto(caller, appointment_id, { rawBytes }, metaOf(req));
    return reply.status(201).send(photo);
  });

  app.patch<{ Params: { note_id: string } }>('/v1/tenant/care-notes/:note_id', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { note_id } = parseWith(z.strictObject({ note_id: z.uuid() }), req.params, '/path');
    const body = parseWith(editNoteSchema, req.body, '/body');
    return deps.service.editNote(caller, note_id, { body: body.body }, metaOf(req));
  });

  app.post<{ Params: { note_id: string } }>('/v1/tenant/care-notes/:note_id/addenda', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { note_id } = parseWith(z.strictObject({ note_id: z.uuid() }), req.params, '/path');
    const body = parseWith(editNoteSchema, req.body, '/body');
    const addendum = await deps.service.addAddendum(caller, note_id, { body: body.body }, metaOf(req));
    return reply.status(201).send(addendum);
  });

  app.get<{ Params: { consumer_id: string } }>('/v1/tenant/consumers/:consumer_id/care-notes', async (req, reply) => {
    noStore(reply);
    const caller = await deps.teamCaller(req);
    const { consumer_id } = parseWith(z.strictObject({ consumer_id: z.uuid() }), req.params, '/path');
    const q = parseWith(bizQuerySchema, req.query, '/query');
    return deps.service.listConsumerNotes(caller, consumer_id, q.business_id, metaOf(req));
  });
}
