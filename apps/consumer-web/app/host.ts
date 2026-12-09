export interface HostLocation {
  readonly protocol: string;
  readonly host: string;
  readonly hostname: string;
}

/** app.koovela.com (e app-stg.koovela.com, app.koovela.localhost) → shell; o resto → páginas públicas. */
export const isAppHost = (request: Request): boolean => /^app(-stg)?\./.test(new URL(request.url).hostname);

/** Origem do shell autenticado correspondente ao host atual (`app(-stg).koovela.com` ou `app.koovela.localhost`). */
export function appOriginFromLocation(loc: HostLocation): string {
  if (/^app(-stg)?\./.test(loc.hostname)) return `${loc.protocol}//${loc.host}`;
  if (loc.hostname === 'staging.koovela.com') return `${loc.protocol}//app-stg.koovela.com`;
  return `${loc.protocol}//app.${loc.host}`;
}

/** Origem da vitrine pública correspondente ao host atual (`staging.koovela.com`, `koovela.com` ou `koovela.localhost`). */
export function publicOriginFromLocation(loc: HostLocation): string {
  if (loc.hostname === 'app-stg.koovela.com') return `${loc.protocol}//staging.koovela.com`;
  if (loc.hostname.startsWith('app.')) return `${loc.protocol}//${loc.host.slice(4)}`;
  return `${loc.protocol}//${loc.host}`;
}

/** Destino seguro para `volta`: caminho relativo (`/x`, sem `//`) ou URL da vitrine/shell do mesmo ambiente. */
export function safeBackTarget(back: string | null, loc: HostLocation): { readonly external: boolean; readonly url: string } | null {
  if (!back) return null;
  if (back.startsWith('/') && !back.startsWith('//')) return { external: false, url: back };
  try {
    const parsed = new URL(back);
    const currentOrigin = `${loc.protocol}//${loc.host}`;
    if (parsed.origin === currentOrigin) {
      return { external: false, url: `${parsed.pathname}${parsed.search}${parsed.hash}` };
    }
    if (parsed.origin === publicOriginFromLocation(loc)) {
      return { external: true, url: parsed.toString() };
    }
  } catch {
    // URL inválida ignorada
  }
  return null;
}
