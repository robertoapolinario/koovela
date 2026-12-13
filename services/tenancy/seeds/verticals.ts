/**
 * Semente do catálogo de verticais e dos termos reservados (spec 005, T012; REQ-NEG-002/003/040).
 *
 * Verticais da DF 4.1 (v0.9): cluster A (beleza e estética) e cluster B (saúde) ativos na v1.0; os
 * clusters das fases 2 e 3 (DF 4.2) entram desativados, para o modelo aceitá-los sem migração
 * destrutiva. Saúde: `price_display = never` e restrições ligadas (DF v0.9 `[D47]`). Vocabulário:
 * "paciente" em saúde, "cliente" em beleza (spec 005, US1 cenário 2).
 *
 * Termos reservados: rotas e subdomínios da CONST 3 e as rotas das webs (REQ-NEG-040); a lista de
 * termos ofensivos é mantida pela Gestão no banco e começa com o mínimo abaixo.
 */
export interface VerticalSeed {
  readonly vertical_code: string;
  readonly cluster: 'A' | 'B' | 'pet' | 'wellness' | 'auto' | 'home' | 'education' | 'events';
  readonly category: string;
  readonly price_display: 'public' | 'never';
  readonly health_restrictions: boolean;
  readonly phase: 'v1.0' | 'phase2' | 'phase3';
  readonly enabled: boolean;
  readonly customer_label: string;
}

const a = (code: string, category: string): VerticalSeed => ({ vertical_code: code, cluster: 'A', category, price_display: 'public', health_restrictions: false, phase: 'v1.0', enabled: true, customer_label: 'cliente' });
const b = (code: string, category: string): VerticalSeed => ({ vertical_code: code, cluster: 'B', category, price_display: 'never', health_restrictions: true, phase: 'v1.0', enabled: true, customer_label: 'paciente' });
const later = (code: string, cluster: VerticalSeed['cluster'], category: string, phase: 'phase2' | 'phase3'): VerticalSeed => ({ vertical_code: code, cluster, category, price_display: 'public', health_restrictions: false, phase, enabled: false, customer_label: 'cliente' });

export const VERTICALS: readonly VerticalSeed[] = [
  a('barbershop', 'Barbearia'),
  a('hair_salon', 'Salão'),
  a('nails', 'Manicure e pedicure'),
  a('brows_lashes', 'Sobrancelhas e cílios'),
  a('makeup', 'Maquiagem'),
  a('waxing', 'Depilação'),
  a('tanning', 'Bronzeamento'),
  a('aesthetics', 'Estética facial e corporal'),
  a('micropigmentation', 'Micropigmentação'),
  a('braiding', 'Trancista'),
  a('nail_bar', 'Esmalteria'),
  b('dentistry', 'Odontologia'),
  b('psychology', 'Psicologia'),
  b('nutrition', 'Nutrição'),
  b('physiotherapy', 'Fisioterapia'),
  b('speech_therapy', 'Fonoaudiologia'),
  b('podiatry', 'Podologia'),
  b('chiropractic', 'Quiropraxia'),
  b('occupational_therapy', 'Terapia ocupacional'),
  later('pet_grooming', 'pet', 'Banho e tosa', 'phase2'),
  later('pet_training', 'pet', 'Adestramento', 'phase2'),
  later('wellness', 'wellness', 'Bem-estar e fitness', 'phase2'),
  later('automotive', 'auto', 'Automotivo', 'phase3'),
  later('home_services', 'home', 'Casa e serviços técnicos', 'phase3'),
  later('education', 'education', 'Educação e aulas', 'phase3'),
  later('events', 'events', 'Eventos', 'phase3'),
];

/**
 * Subdomínios e caminhos da CONST 3, rotas das webs e da API (REQ-NEG-040; edge case da spec).
 * `dev` é o ambiente de Desenvolvimento/Homologação (D54); `staging` continua reservado até a limpeza do DNS
 * antigo (Fase 4 da migração para o dev).
 */
export const RESERVED_ROUTES: readonly string[] = [
  'app', 'painel', 'api', 'admin', 'bi', 'parceiros', 'status', 'cdn', 'www', 'pro', 'ajuda', 'termos', 'privacidade',
  'dev', 'staging', 'mail', 'news', 'well-known', 'koovela', 'suporte', 'entrar', 'login', 'cadastro', 'confirmar-email',
  'confirmar-conta', 'criar-conta', 'etapa-2', 'perfil', 'profile', 'convite', 'onboarding', 'businesses', 'public',
  'v1', 'v2', 'static', 'assets', 'favicon', 'robots', 'sitemap', 'security', 'busca', 'vitrine', 'blog', 'imprensa',
];

/** Mínimo inicial de termos ofensivos (palavra inteira entre hífens); a Gestão completa no banco. */
export const OFFENSIVE: readonly string[] = ['porra', 'caralho', 'merda', 'puta', 'puto', 'foda', 'fodase', 'buceta', 'cacete', 'arrombado', 'viado', 'bosta'];
