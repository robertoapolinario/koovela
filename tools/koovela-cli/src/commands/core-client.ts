import { randomUUID } from 'node:crypto';
import { loadKeys } from '@koovela/platform-config';

/**
 * Cliente do CLI para a API interna do `core` (`/v1/internal/tenancy`, research R12). Só pela rede
 * interna dos hosts (o gateway responde 404 a /v1/internal vindo da borda). A credencial de serviço
 * é definida com a própria API interna (T032); até lá o cliente só leva os ids de rastreio.
 */
export interface CoreRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  readonly body?: unknown;
  readonly idempotencyKey?: string;
}

export async function callCore<T>(req: CoreRequest, headers: Record<string, string> = {}): Promise<T> {
  const { CORE_URL } = loadKeys(['CORE_URL']);
  const res = await fetch(new URL(req.path, CORE_URL), {
    method: req.method,
    headers: {
      accept: 'application/json',
      'x-request-id': randomUUID(),
      'x-correlation-id': randomUUID(),
      ...(req.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(req.idempotencyKey ? { 'idempotency-key': req.idempotencyKey } : {}),
      ...headers,
    },
    ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : undefined;
  if (!res.ok) {
    const code = (data as { code?: string } | undefined)?.code ?? `http_${res.status}`;
    throw new Error(`core respondeu ${res.status} (${code})`);
  }
  return data as T;
}
