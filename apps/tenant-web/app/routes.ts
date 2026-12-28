import { index, layout, prefix, route, type RouteConfig } from '@react-router/dev/routes';

/** painel.koovela.com: menu lateral P01…P26 com seletor de filial; /pro (KD1…KD7); onboarding O01–O05 fora do menu. */
const tenant: [string, string][] = [
  ['loyalty', 'P20'],
  ['invoices', 'P23'],
];

export default [
  layout('routes/tenant-layout.tsx', [
    // P01 · Dashboard, parte da configuração (spec 005, T028; Figma 10:126).
    index('routes/dashboard.tsx', { id: 'P01' }),
    route('agenda', 'routes/agenda.tsx', { id: 'P03' }),
    route('agenda/new', 'routes/manual-booking.tsx', { id: 'P05' }),
    route('agenda/affected', 'routes/agenda-affected.tsx', { id: 'P03-affected' }),
    route('agenda/pending', 'routes/agenda-pending.tsx', { id: 'P03-pending' }),
    // P21 · Financeiro: recebimentos, split e estorno manual (spec 012 US6, T046; Figma 14:2693).
    route('finance', 'routes/finance.tsx', { id: 'P21' }),
    // P24 · Avaliações e respostas (spec 016 US3, T025; Figma 202:16956).
    route('reviews', 'routes/reviews.tsx', { id: 'P24' }),
    // P06 · Gestão de séries recorrentes (spec 013, T035) e P06 › Nova série (T016).
    route('series', 'routes/series.tsx', { id: 'P06' }),
    route('series/settings', 'routes/series-settings.tsx', { id: 'P06-settings' }),
    route('series/new', 'routes/series-new.tsx', { id: 'P06-new' }),
    // P07 · Fila de espera e encaixe (spec 014, US3; Figma 220:14718).
    route('waitlist', 'routes/waitlist.tsx', { id: 'P07' }),
    // P08 · Horário ocioso (spec 014, US4; Figma 220:14975).
    route('idle-slots', 'routes/idle-slots.tsx', { id: 'P08' }),
    ...tenant.map(([path, id]) => route(path, 'routes/screen.tsx', { id })),
    // Spec 006: P12 (serviços e grupos), P13 (combos), P14 (pacotes).
    route('catalog', 'routes/catalog.tsx', { id: 'P12' }),
    route('catalog/combos', 'routes/catalog-combos.tsx', { id: 'P13' }),
    route('catalog/packages', 'routes/catalog-packages.tsx', { id: 'P14' }),
    // Spec 005: P26 (link, QR e perfil público), P25 (filiais), P18 (horário) e dados cadastrais.
    route('settings', 'routes/settings-link-qr.tsx', { id: 'P26' }),
    route('settings/branches', 'routes/branches.tsx', { id: 'P25' }),
    route('settings/hours', 'routes/hours.tsx', { id: 'P18' }),
    route('settings/client-profile', 'routes/settings-client-profile.tsx', { id: 'P26-client-profile' }),
    // Spec 020 US1: P26 Anotações e P10 Consentimento no balcão.
    route('settings/care-notes', 'routes/settings-care-notes.tsx', { id: 'P26-care-notes' }),
    route('clients', 'routes/clients.tsx', { id: 'P11' }),
    route('clients/consent', 'routes/clients-consent.tsx', { id: 'P10' }),
    route('clients/:consumer_id', 'routes/clients-detail.tsx', { id: 'P09' }),
    // P19 · Política de cancelamento e no-show (spec 010 US1/US6).
    route('settings/policy', 'routes/policy.tsx', { id: 'P19' }),
    // P37 · Contestações de multa — fila da filial (spec 010 US5; Figma 136:7729).
    route('settings/disputes', 'routes/disputes.tsx', { id: 'P37' }),
    // P15/P16/P17 (specs 003 + 007): equipe, escalas, folgas, trocas e comissões.
    route('team', 'routes/team.tsx', { id: 'P15' }),
    route('team/schedules', 'routes/schedules.tsx', { id: 'P17' }),
    route('team/commission', 'routes/commission.tsx', { id: 'P16' }),
    // P26 › Sessões de suporte (spec 003, T076).
    route('settings/support-sessions', 'routes/support-sessions.tsx', { id: 'P26-support' }),
    // P26 › Trilha de auditoria do próprio tenant (spec 004, T049; sem frame no protótipo).
    route('settings/audit', 'routes/settings-audit.tsx', { id: 'P26-audit' }),
    // T051 (spec 011): P26b — Consumo do mês por canal (Figma P26b).
    route('settings/notifications/usage', 'routes/settings-notifications-usage.tsx', { id: 'P26b' }),
    route('notifications', 'routes/notifications.tsx', { id: 'P28' }),
  ]),
  // Entrada da equipe (spec 003, T056): fora do menu lateral.
  route('entrar', 'routes/entrar.tsx', { id: 'W05-staff-login' }),
  route('convite', 'routes/convite.tsx', { id: 'W05-staff-invite' }),
  // Aceite dos termos (spec 005, T065): o painel fica bloqueado até aceitar.
  route('terms', 'routes/terms.tsx', { id: 'P38' }),
  // Conta de equipe criada pela própria pessoa (spec 003, correção de 2026-11-29; O01, parte da conta).
  route('criar-conta', 'routes/criar-conta.tsx', { id: 'O01-account' }),
  route('confirmar-conta', 'routes/confirmar-conta.tsx', { id: 'O01-account-confirm' }),
  ...prefix('pro', [
    layout('routes/pro-layout.tsx', [
      index('routes/pro/agenda.tsx', { id: 'KD1' }),
      // T038 (spec 012): KD8 — Pagamento no local e pedido do restante.
      route('agenda/payment', 'routes/pro/agenda-payment.tsx', { id: 'KD8' }),
      // Spec 020 US2: KD2 — Anotação do atendimento.
      route('agenda/care-note', 'routes/pro/care-note.tsx', { id: 'KD2' }),
      route('commissions', 'routes/pro/commissions.tsx', { id: 'KD3' }),
      route('time-off', 'routes/pro/time-off.tsx', { id: 'KD4' }),
      route('profile', 'routes/pro/profile.tsx', { id: 'KD5' }),
      // Avaliações próprias e resposta (spec 016 US3, T025; Figma 204:9623), a partir da KD5.
      route('profile/reviews', 'routes/pro/profile-reviews.tsx', { id: 'KD5-reviews' }),
      // T045 (spec 011): KD6 — Preferências de avisos da equipe.
      route('profile/notifications', 'routes/pro/profile/notifications.tsx', { id: 'KD6' }),
      // T019 (spec 012): KD7 — Recebedor do colaborador.
      route('profile/payee', 'routes/pro/profile-payee.tsx', { id: 'KD7' }),
    ]),
  ]),
  ...prefix('onboarding', [
    // O01–O05 (spec 005, T028): um fluxo só, passo pela URL.
    layout('routes/onboarding-layout.tsx', [
      route(':step', 'routes/onboarding.tsx', { id: 'O01-step' }),
      route('payee', 'routes/onboarding-payee.tsx', { id: 'O05-payee' }),
    ]),
  ]),
  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
