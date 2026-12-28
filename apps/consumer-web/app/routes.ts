import { index, layout, route, type RouteConfig } from '@react-router/dev/routes';

/**
 * Um app, dois hosts (decidido nos loaders pelo Host):
 * - app.koovela.com → shell do consumidor (barra superior W06/W16/W17/W20);
 * - koovela.com → institucional e /{slug}[/{filial}] (W07).
 * Os caminhos do shell são slugs reservados (lista em app/slug.ts; a 005 bloqueia o cadastro).
 */
export default [
  index('routes/index.tsx'),
  // W05 (spec 003): app.koovela.com/entrar; `entrar` é slug reservado (app/slug.ts).
  route('entrar', 'routes/entrar.tsx', { id: 'W05' }),
  route('perfil/etapa-2', 'routes/etapa-2.tsx', { id: 'W12' }),
  route('confirmar-email', 'routes/confirmar-email.tsx', { id: 'W12-confirm' }),
  layout('routes/app-layout.tsx', [
    route('appointments', 'routes/appointments.tsx', { id: 'W06' }),
    route('appointments/:appointment_id', 'routes/appointment-detail.tsx', { id: 'W11' }),
    route('series', 'routes/series.tsx', { id: 'W16' }),
    route('loyalty', 'routes/app-screen.tsx', { id: 'W17' }),
    // W20 (spec 003, T082): perfil, aparelhos e excluir conta.
    route('profile', 'routes/profile.tsx', { id: 'W20' }),
    // T023 (spec 011): W21 — Central de avisos do consumidor.
    route('avisos', 'routes/avisos.tsx', { id: 'W21' }),
    // T041 (spec 011): W20 — Preferências de avisos do consumidor.
    route('perfil/notificacoes', 'routes/perfil.notificacoes.tsx', { id: 'W20-notificacoes' }),
    // T032 (spec 012): W20 — Meios de pagamento (cartões salvos).
    route('perfil/pagamentos', 'routes/perfil.pagamentos.tsx', { id: 'W23' }),
    // T082 (spec 012): Pagamento de pedido de restante/diferença (sem quadro próprio no Figma).
    route('pagamento-pedido/:requestId', 'routes/pagamento-pedido.tsx', { id: 'W24-payment-request' }),
    // Spec 016: W18 — Avaliação pós-atendimento.
    route('avaliar/:appointmentId', 'routes/avaliar.$appointmentId.tsx', { id: 'W18' }),
    // Spec 014: W19 — Fila de espera e aviso de vaga.
    route('fila', 'routes/fila.tsx', { id: 'W19' }),
    // Spec 020: W31 / W32 — Consentimento para anotações de atendimento.
    route('consentimento/:businessId', 'routes/consentimento.$businessId.tsx', { id: 'W31' }),
    route('perfil/anotacoes', 'routes/perfil.anotacoes.tsx', { id: 'W32' }),
    route('historico/anotacoes', 'routes/historico.anotacoes.tsx', { id: 'W06-care-notes' }),
    route('oferta/:offerId', 'routes/oferta.$offerId.tsx', { id: 'W19-offer' }),
  ]),
  // T031 (spec 011): Link de gestão sem login.
  route('a/:token', 'routes/a.$token.tsx', { id: 'W30' }),
  // Spec 020: W31 — Pedido de consentimento pelo link de uso único sem login.
  route('a/consentimento/:token', 'routes/a.consentimento.$token.tsx', { id: 'W31-link' }),
  route(':slug/agendar/pagamento', 'routes/book-payment.tsx', { id: 'W13' }),
  route(':slug/agendar', 'routes/book.tsx', { id: 'W10' }),
  route(':slug/servico/:id', 'routes/public-service.tsx', { id: 'W08' }),
  route(':slug', 'routes/public-slug.tsx', { id: 'W07' }),
  route(':slug/:branch', 'routes/public-slug.tsx', { id: 'W07-branch' }),
  route('*', 'routes/not-found.tsx'),
] satisfies RouteConfig;
