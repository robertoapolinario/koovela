/**
 * Transporte único do SDK: base da API do ambiente + X-Correlation-Id. É o ÚNICO lugar que chama fetch
 * no código de cliente (regra koovela/no-raw-fetch).
 */
let baseUrl = '';
let web = false;
let bearer: (() => Promise<string | undefined>) | undefined;

/**
 * `web: true` (navegador): manda os cookies da sessão (`credentials: 'include'`) e devolve o `kv_csrf`
 * no cabeçalho `X-Koovela-CSRF` (spec 003, T019). Apps usam Bearer e não ligam isto.
 */
export function configureSdk(opts: { baseUrl: string; web?: boolean; accessToken?: () => Promise<string | undefined> }): void {
  baseUrl = opts.baseUrl.replace(/\/$/, '');
  web = opts.web ?? false;
  bearer = opts.accessToken;
}

function csrfFromCookie(): string | undefined {
  const doc = (globalThis as { document?: { cookie?: string } }).document;
  const m = /(?:^|;\s*)kv_csrf=([^;]+)/.exec(doc?.cookie ?? '');
  return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

/** api.<ambiente>.koovela.com (ou api-stg.koovela.com no staging) a partir do host atual da web. */
export function apiBaseFromHost(hostname: string, protocol = 'https:'): string {
  if (hostname === 'staging.koovela.com' || /^[a-z]+-stg\.koovela\.com$/.test(hostname)) {
    return `${protocol}//api-stg.koovela.com`;
  }
  const apex = hostname.replace(/^(app|painel|admin|bi)\./, '');
  return `${protocol}//api.${apex}`;
}

export async function koovelaFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const csrf = web ? csrfFromCookie() : undefined;
  // Apps: Bearer do access token em memória (renovado pelo refresh do secure-store).
  const token = bearer ? await bearer() : undefined;
  const headers = { accept: 'application/json', ...(csrf ? { 'x-koovela-csrf': csrf } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}), ...init.headers };
  const res = await fetch(`${baseUrl}${url}`, { ...init, headers, ...(web ? { credentials: 'include' as const } : {}) });
  // JSON na maioria das rotas; SVG e texto como texto; PDF e imagens como bytes (QR da spec 005).
  const type = res.headers.get('content-type') ?? '';
  const body =
    res.status === 204 || res.status === 301
      ? undefined
      : type.includes('json')
        ? await res.json().catch(() => undefined)
        : type.startsWith('text/') || type.startsWith('image/svg')
          ? await res.text()
          : type
            ? await res.arrayBuffer()
            : await res.json().catch(() => undefined);
  return { data: body, status: res.status, headers: res.headers } as T;
}
