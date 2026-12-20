import { AppError } from '@koovela/platform-errors';
import {
  ACTOR_HEADER,
  BRANCH_SCOPE_HEADER,
  GATEWAY_TOKEN_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
} from '@koovela/platform-tenancy';

const FORWARDED_HEADERS = [
  GATEWAY_TOKEN_HEADER,
  ACTOR_HEADER,
  ROLES_HEADER,
  TENANT_HEADER,
  BRANCH_SCOPE_HEADER,
] as const;

/**
 * Resolução da identidade canônica `professional_id` do colaborador autenticado via 007 (`GET /v1/pro/profile`).
 */
export interface WorkforceSelfPort {
  getOwnProfessionalId(input: {
    readonly tenantId: string;
    readonly headers: Readonly<Record<string, unknown>>;
  }): Promise<string | null>;
}

export function httpWorkforceSelfClient(opts: { readonly baseUrl: string }): WorkforceSelfPort {
  return {
    async getOwnProfessionalId(input) {
      const forwarded: Record<string, string> = {};
      for (const name of FORWARDED_HEADERS) {
        const value = input.headers[name];
        if (typeof value === 'string' && value.length > 0) {
          forwarded[name] = value;
        }
      }
      forwarded[TENANT_HEADER] = input.tenantId;

      let res: Response;
      try {
        res = await fetch(`${opts.baseUrl}/v1/pro/profile`, {
          headers: forwarded,
          signal: AbortSignal.timeout(3000),
        });
      } catch (err) {
        throw new AppError('platform.dependency_unavailable', 503, { cause: err });
      }

      if (res.status === 403 || res.status === 404) return null;
      if (!res.ok) throw new AppError('platform.dependency_unavailable', 503);

      const body = (await res.json()) as { professional_id?: unknown };
      return typeof body.professional_id === 'string' && body.professional_id.trim().length > 0
        ? body.professional_id.trim()
        : null;
    },
  };
}
