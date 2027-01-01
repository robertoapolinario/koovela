import type { RetentionRule } from '../src/retention/purge.ts';

/**
 * Prazos iniciais da tabela "Dados pessoais" da spec 011 (T065, REQ-FND-045). São valores de partida: quando a
 * 022 entregar a tabela de retenção, a tarefa passa a ler de lá, sem mudar o expurgo.
 */
export const NOTIFICATION_RETENTION: readonly RetentionRule[] = [
  { category: 'invalid_push_tokens', retentionDays: 30, action: 'delete' },
  { category: 'inbox_content', retentionDays: 90, action: 'delete' },
  { category: 'delivery_logs', retentionDays: 365, action: 'delete' },
  { category: 'manage_link_usage', retentionDays: 90, action: 'delete' },
];
