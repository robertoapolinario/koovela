/** Slug canônico (CONST 3): minúsculas, sem acento, só [a-z0-9-]. */
export function normalizeSlug(raw: string): string {
  return decodeURIComponent(raw)
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Caminhos do shell e técnicos: nunca podem virar slug de negócio (a 005 valida no cadastro). */
export const RESERVED_SLUGS: ReadonlySet<string> = new Set([
  'appointments', 'series', 'loyalty', 'profile', 'assets', 'healthz', 'well-known', 'api', 'app', 'admin', 'painel',
  'bi', 'cdn', 'status', 'parceiros', 'seguranca', 'privacidade', 'suporte', 'termos', 'login', 'entrar',
  // spec 003: etapa 2 e confirmação de e-mail (W12)
  'perfil', 'confirmar-email',
  // spec 005: rotas técnicas e de cadastro (o registro global de slugs também as reserva)
  'businesses', 'public', 'v1', 'criar-conta', 'confirmar-conta', 'onboarding',
  // spec 012: pagamento de pedido do restante/diferença
  'pagamento-pedido',
  // spec 016: avaliação do atendimento (W18)
  'avaliar',
  // spec 014: fila de espera (W19)
  'fila',
  // spec 020: consentimento de anotações (W31)
  'consentimento',
  'oferta',
]);

/**
 * Slug da página de estabelecimento aberta (`koovela.com/{slug}`), para as flags valerem o tenant
 * daquele estabelecimento (spec 004, REQ-FLG-004). Telas sem tenant (ex.: Meus agendamentos) → nenhum.
 */
export function currentPageSlug(pathname: string): string | undefined {
  const first = pathname.split('/').filter(Boolean)[0];
  if (!first) return undefined;
  const slug = normalizeSlug(first);
  return slug && !RESERVED_SLUGS.has(slug) ? slug : undefined;
}
