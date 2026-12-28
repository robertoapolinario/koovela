import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { ObjectStore } from '@koovela/platform-media';
import type { WorkforcePorts } from '../ports.ts';
import type { WorkforceSpaces } from '../tenant-db.ts';
import {
  DEFAULT_CONSENT_TEXT_VERSION,
  decidePortfolioPhoto,
  deleteMyPortfolioPhoto,
  listMyPortfolio,
  listPortfolioQueue,
  updatePortfolioSettings,
  uploadPortfolioPhoto,
} from '../portfolio/portfolio.ts';
import { tenantCaller } from './caller.ts';
import { parseWith } from './problem.ts';

const uuid = z.uuid();
const decisionBody = z.strictObject({ decision: z.enum(['approve', 'reject']) });
const settingsBody = z.strictObject({ business_id: uuid, require_approval: z.boolean() });

export interface PortfolioRoutesOptions {
  readonly spaces: WorkforceSpaces;
  readonly ports: WorkforcePorts;
  readonly store: ObjectStore;
  readonly cdnBaseUrl: string;
  readonly maxBytes: number;
  readonly gatewayToken: () => string | undefined;
  readonly assertFlag: (req: FastifyRequest, tenantId: string) => void;
  readonly now?: (() => Date) | undefined;
}

/**
 * Rotas de portfólio do colaborador e fila de aprovação (spec 007 US7, T054, REQ-EQP-060/061/070).
 * A tela de aprovação na P15 fica parada aguardando quadro no Figma; as rotas e testes estão prontos.
 */
export function registerPortfolioRoutes(app: FastifyInstance, opts: PortfolioRoutesOptions): void {
  const gw = opts.gatewayToken;

  app.get('/v1/pro/portfolio', async (req) => {
    const c = tenantCaller(req, gw());
    opts.assertFlag(req, c.tenantId);
    return listMyPortfolio(opts.spaces.tenant(c.tenantId), opts.ports, c);
  });

  app.post('/v1/pro/portfolio', async (req, reply) => {
    const c = tenantCaller(req, gw());
    opts.assertFlag(req, c.tenantId);
    let fileBuf: Buffer | undefined;
    let consent = false;
    let consentTextVersion = DEFAULT_CONSENT_TEXT_VERSION;
    let caption: string | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'file' && part.fieldname === 'file') {
        fileBuf = await part.toBuffer();
      } else if (part.type === 'field') {
        if (part.fieldname === 'consent') consent = part.value === true || part.value === 'true';
        else if (part.fieldname === 'consent_text_version') consentTextVersion = String(part.value);
        else if (part.fieldname === 'caption') caption = String(part.value);
      }
    }
    if (!fileBuf) throw new AppError('platform.validation', 422);
    const created = await uploadPortfolioPhoto(
      {
        tenant: opts.spaces.tenant(c.tenantId),
        ports: opts.ports,
        store: opts.store,
        cdnBaseUrl: opts.cdnBaseUrl,
        maxBytes: opts.maxBytes,
        now: opts.now,
      },
      c,
      { body: fileBuf, consent, consentTextVersion, caption },
    );
    return reply.status(201).send(created);
  });

  app.delete<{ Params: { photo_id: string } }>('/v1/pro/portfolio/:photo_id', async (req, reply) => {
    const c = tenantCaller(req, gw());
    opts.assertFlag(req, c.tenantId);
    const photoId = parseWith(uuid, req.params.photo_id, '/params/photo_id');
    await deleteMyPortfolioPhoto(opts.spaces.tenant(c.tenantId), opts.ports, c, photoId);
    return reply.status(204).send();
  });

  app.get('/v1/tenant/portfolio', async (req) => {
    const c = tenantCaller(req, gw());
    opts.assertFlag(req, c.tenantId);
    const q = parseWith(z.object({ state: z.enum(['pending', 'approved', 'rejected']).optional() }), req.query, '/query');
    return listPortfolioQueue(opts.spaces.tenant(c.tenantId), c, q.state ?? 'pending');
  });

  app.post<{ Params: { photo_id: string } }>('/v1/tenant/portfolio/:photo_id/decision', async (req) => {
    const c = tenantCaller(req, gw());
    opts.assertFlag(req, c.tenantId);
    const photoId = parseWith(uuid, req.params.photo_id, '/params/photo_id');
    const body = parseWith(decisionBody, req.body, '/body');
    return decidePortfolioPhoto(opts.spaces.tenant(c.tenantId), c, photoId, body.decision, opts.now?.());
  });

  app.put('/v1/tenant/portfolio/settings', async (req) => {
    const c = tenantCaller(req, gw());
    opts.assertFlag(req, c.tenantId);
    const body = parseWith(settingsBody, req.body, '/body');
    return updatePortfolioSettings(opts.spaces.tenant(c.tenantId), c, body.business_id, body.require_approval, opts.now?.());
  });
}
