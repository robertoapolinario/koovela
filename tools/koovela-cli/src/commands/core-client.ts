import { randomUUID } from 'node:crypto';
import { loadKeys } from '@koovela/platform-config';

/**
 * Cliente do CLI para a API interna do `core` (`/v1/internal/tenancy`, research R12). Só pela rede
 * interna dos hosts (o gateway responde 404 a /v1/internal vindo da borda). A credencial de serviço do
 * perfil SRE é `TENANCY_SERVICE_TOKEN` (T032); o operador vai em `X-Koovela-Operator` (id técnico,
 * de `--operator` ou `KOOVELA_OPERATOR`, nunca e-mail).
 */
export interface CoreRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
  readonly idempotencyKey?: string;
  readonly operator?: string;
  readonly headers?: Readonly<Record<string, string>>;
}

export class CoreError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(`core respondeu ${status} (${code})`);
    this.status = status;
    this.code = code;
  }
}

export type CallCore = <T>(req: CoreRequest) => Promise<T>;

export async function callCore<T>(req: CoreRequest, headers: Record<string, string> = {}): Promise<T> {
  const { CORE_URL, TENANCY_SERVICE_TOKEN } = loadKeys(['CORE_URL', 'TENANCY_SERVICE_TOKEN']);
  const res = await fetch(new URL(req.path, CORE_URL), {
    method: req.method,
    headers: {
      accept: 'application/json',
      'x-request-id': randomUUID(),
      'x-correlation-id': randomUUID(),
      ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(req.idempotencyKey ? { 'idempotency-key': req.idempotencyKey } : {}),
      ...(TENANCY_SERVICE_TOKEN ? { authorization: `Bearer ${TENANCY_SERVICE_TOKEN}` } : {}),
      ...(req.operator ? { 'x-koovela-operator': req.operator } : {}),
      ...req.headers,
      ...headers,
    },
    ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    throw new CoreError(res.status, (data as { code?: string } | undefined)?.code ?? `http_${res.status}`);
  }
  return data as T;
}
