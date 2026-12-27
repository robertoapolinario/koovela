import { index, layout, route, type RouteConfig } from '@react-router/dev/routes';

/** admin.koovela.com: menu G01…G10 + B01 (abre bi.koovela.com). Atrás do Cloudflare Access com MFA. */
const screens: [string, string][] = [
  ['onboarding-kyc', 'G04'], ['grants', 'G06'],
  ['billing', 'G07'],
];

export default [
  layout('routes/admin-layout.tsx', [
    index('routes/screen.tsx', { id: 'G01' }),
    // G03 · Provisionamento e migração de schema (spec 002, T073; Figma 17:686).
    route('schemas', 'routes/schemas/route.tsx', { id: 'G03' }),
    ...screens.map(([path, id]) => route(path, 'routes/screen.tsx', { id })),
    // G02 · Tenants, ações mínimas da spec 005 (troca de slug e faixa do sinal de saúde); a tela completa é da 021.
    route('tenants', 'routes/tenants-actions.tsx', { id: 'G02' }),
    // G05 · Impersonation (spec 003, T075; Figma 17:1166).
    route('impersonation', 'routes/impersonation.tsx', { id: 'G05' }),
    // G08 · Antifraude, estornos e chargebacks (spec 012, T046; Figma 18:1040).
    route('antifraud', 'routes/antifraud.tsx', { id: 'G08' }),
    // G09 · Feature flags (spec 004, T054; Figma 18:1236).
    route('feature-flags', 'routes/flags.tsx', { id: 'G09' }),
    // G10 · Trilha de auditoria (spec 004, T048; Figma 18:1472).
    route('audit', 'routes/audit.tsx', { id: 'G10' }),
    // Contas da Gestão (spec 003, T067).
    route('contas', 'routes/contas.tsx', { id: 'G27' }),
    // Sugestões de catálogo por vertical (spec 006, T018).
    route('catalog-suggestions', 'routes/catalog-suggestions.tsx', { id: 'G25' }),
    // G29 · Limites do horário ocioso (spec 014, US4; Figma 220:20146).
    route('idle-limits', 'routes/idle-limits.tsx', { id: 'G29' }),
    // T037 & T051 (spec 011): Modelos, política de canais, limites e custos.
    route('notifications', 'routes/notifications/index.tsx', { id: 'G20' }),
    route('notifications/limits', 'routes/notifications/limits.tsx', { id: 'G22' }),
    // T013 (spec 012, REQ-PAG-044): Configuração versionada de taxas da Koovela com aprovação dupla.
    route('payments/fee-config', 'routes/payments-fee-config.tsx', { id: 'G26' }),
    // G28 · Conciliação: fila de divergências (spec 012 US7, T052; REQ-PAG-072). Tela nova, sem quadro no protótipo.
    route('payments/reconciliation', 'routes/payments-reconciliation.tsx', { id: 'G28' }),
    // G30 e G31 · Moderação de avaliações (spec 016, história 4; Figma 203:12891 e 203:13181).
    route('moderation', 'routes/moderation/queue.tsx', { id: 'G30' }),
    route('moderation/terms', 'routes/moderation/terms.tsx', { id: 'G31' }),
  ]),
  // Entrada e ativação da conta da Gestão (spec 003, T067): fora do menu.
  route('entrar', 'routes/entrar.tsx', { id: 'G00-login' }),
  route('ativar', 'routes/ativar.tsx', { id: 'G00-activate' }),
  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
