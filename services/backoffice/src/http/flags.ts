import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AppError } from '@koovela/platform-errors';
import type { Viewer } from '../audit/search.ts';
import type { ChangeResult, ConfigInput } from '../flags/change.ts';
import { parseWith, problemHandler } from './problem.ts';
import { adminViewer } from './viewer.ts';

/**
 * Rotas da G09 (spec 004, T053; REQ-FLG-007..011): `feature_flag.read` e `feature_flag.change` na
 * matriz (a segunda `sensitive` e com `justification_required`). Concorrência otimista por `If-Match`.
 */
export interface FlagsService {
  list(): Promise<unknown[]>;
  versions(key: string): Promise<unknown[]>;
  change(v: Viewer, i: { flagKey: string; ifMatch: number; environment: 'staging' | 'production'; config: ConfigInput; justification: string; dryRun?: boolean | undefined }): Promise<ChangeResult>;
  revert(v: Viewer, i: { flagKey: string; ifMatch: number; toVersion: number; justification: string }): Promise<ChangeResult>;
}

const key = z.string().regex(/^[a-z_]+\.[a-z_]+$/);
const uuid = z.uuid();
const config = z.strictObject({
  default: z.boolean(),
  kill_switch_off: z.boolean().optional(),
  exclude: z.array(uuid).max(500).optional(),
  include: z.array(uuid).max(500).optional(),
  verticals: z.array(z.string().max(32)).max(50).optional(),
  percentage: z.number().int().min(0).max(10_000).optional(),
  reshuffle: z.boolean().optional(),
});
const changeBody = z.strictObject({ environment: z.enum(['staging', 'production']), config, justification: z.string().min(10).max(500), dry_run: z.boolean().optional() });
const revertBody = z.strictObject({ to_version: z.number().int().min(1), justification: z.string().min(10).max(500) });

function ifMatch(req: FastifyRequest): number {
  const raw = String(req.headers['if-match'] ?? '').replace(/^W\//, '').replace(/"/g, '');
  if (!/^\d{1,9}$/.test(raw)) throw new AppError('platform.validation_failed', 400, { errors: [{ pointer: '/headers/if-match', code: 'version' }] });
  return Number(raw);
}

export async function flagsRoutes(app: FastifyInstance, opts: { readonly service: FlagsService; readonly gatewayToken: () => string | undefined }): Promise<void> {
  problemHandler(app);
  const sre = (req: FastifyRequest) => {
    const v = adminViewer(req, opts.gatewayToken());
    if (v.profile !== 'sre') throw new AppError('authz.forbidden', 403);
    return v;
  };
  app.get('/v1/admin/flags', async (req, reply) => {
    sre(req);
    void reply.header('cache-control', 'no-store');
    return { items: await opts.service.list() };
  });
  app.get<{ Params: { flag_key: string } }>('/v1/admin/flags/:flag_key/versions', async (req) => {
    sre(req);
    return { items: await opts.service.versions(parseWith(key, req.params.flag_key, '/path/flag_key')) };
  });
  app.put<{ Params: { flag_key: string } }>('/v1/admin/flags/:flag_key', async (req) => {
    const v = sre(req);
    const b = parseWith(changeBody, req.body, '/body');
    return opts.service.change(v, { flagKey: parseWith(key, req.params.flag_key, '/path/flag_key'), ifMatch: ifMatch(req), environment: b.environment, config: b.config, justification: b.justification, dryRun: b.dry_run });
  });
  app.post<{ Params: { flag_key: string } }>('/v1/admin/flags/:flag_key/revert', async (req) => {
    const v = sre(req);
    const b = parseWith(revertBody, req.body, '/body');
    return opts.service.revert(v, { flagKey: parseWith(key, req.params.flag_key, '/path/flag_key'), ifMatch: ifMatch(req), toVersion: b.to_version, justification: b.justification });
  });
}
