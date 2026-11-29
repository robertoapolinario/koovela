import { index, layout, prefix, route, type RouteConfig } from '@react-router/dev/routes';

/** painel.koovela.com: menu lateral P01…P26 com seletor de filial; /pro (KD1/KD3/KD4/KD5); onboarding O01–O05 fora do menu. */
const tenant: [string, string][] = [
  ['agenda', 'P03'], ['clients', 'P11'], ['catalog', 'P12'], ['loyalty', 'P20'],
  ['idle-slots', 'P08'], ['reviews', 'P24'], ['finance', 'P21'], ['invoices', 'P23'], ['settings', 'P26'],
];
const pro: [string, string][] = [['commissions', 'KD3'], ['time-off', 'KD4'], ['profile', 'KD5']];

export default [
  layout('routes/tenant-layout.tsx', [
    index('routes/screen.tsx', { id: 'P01' }),
    ...tenant.map(([path, id]) => route(path, 'routes/screen.tsx', { id })),
    // P15 (spec 003): equipe e convites.
    route('team', 'routes/team.tsx', { id: 'P15' }),
    // P26 › Sessões de suporte (spec 003, T076).
    route('settings/support-sessions', 'routes/support-sessions.tsx', { id: 'P26-support' }),
    // P26 › Trilha de auditoria do próprio tenant (spec 004, T049; sem frame no protótipo).
    route('settings/audit', 'routes/settings-audit.tsx', { id: 'P26-audit' }),
  ]),
  // Entrada da equipe (spec 003, T056): fora do menu lateral.
  route('entrar', 'routes/entrar.tsx', { id: 'staff-login' }),
  route('convite', 'routes/convite.tsx', { id: 'staff-invite' }),
  // Conta de equipe criada pela própria pessoa (spec 003, correção de 2026-11-29; O01, parte da conta).
  route('criar-conta', 'routes/criar-conta.tsx', { id: 'staff-signup' }),
  route('confirmar-conta', 'routes/confirmar-conta.tsx', { id: 'staff-signup-confirm' }),
  ...prefix('pro', [
    layout('routes/pro-layout.tsx', [index('routes/screen.tsx', { id: 'KD1' }), ...pro.map(([path, id]) => route(path, 'routes/screen.tsx', { id }))]),
  ]),
  ...prefix('onboarding', [
    layout('routes/onboarding-layout.tsx', ['O01', 'O02', 'O03', 'O04', 'O05'].map((id) => route(id.toLowerCase(), 'routes/screen.tsx', { id }))),
  ]),
  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
