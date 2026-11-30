/** Base pública do site por ambiente (domínios canônicos da CONST 3). */
export function siteBase(env: string): string {
  if (env === 'production') return 'https://koovela.com';
  if (env === 'staging') return 'https://staging.koovela.com';
  return 'http://koovela.localhost';
}

/** Link de compartilhar e QR: `/{slug}[/{filial}]?src=link|qr` (REQ-NEG-044; research R10). */
export function publicLink(base: string, slug: string, branchSlug: string | null | undefined, src: 'link' | 'qr'): string {
  return `${base}/${slug}${branchSlug ? `/${branchSlug}` : ''}?src=${src}`;
}
