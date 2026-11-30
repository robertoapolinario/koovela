/**
 * Purge do cache da Cloudflare ao publicar ou editar a página pública (spec 005, research R5; API
 * gratuita). Sem token configurado (local, testes), não faz nada; falha no purge não desfaz a ação
 * (o cache expira em 60 s de qualquer forma).
 */
export type Purger = (urls: readonly string[]) => Promise<void>;

export function cloudflarePurger(cfg: { readonly token?: string | undefined; readonly zoneId?: string | undefined; readonly fetch?: typeof fetch }): Purger {
  return async (urls) => {
    if (!cfg.token || !cfg.zoneId || urls.length === 0) return;
    const f = cfg.fetch ?? fetch;
    await f(`https://api.cloudflare.com/client/v4/zones/${cfg.zoneId}/purge_cache`, {
      method: 'POST',
      headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ files: urls.slice(0, 30) }),
      signal: AbortSignal.timeout(4000),
    }).catch(() => undefined);
  };
}

export const publicUrls = (slug: string, branchSlugs: readonly (string | null)[] = []) => [
  `https://koovela.com/${slug}`,
  `https://api.koovela.com/v1/public/${slug}`,
  ...branchSlugs.filter((b): b is string => !!b).flatMap((b) => [`https://koovela.com/${slug}/${b}`, `https://api.koovela.com/v1/public/${slug}?branch=${b}`]),
];
