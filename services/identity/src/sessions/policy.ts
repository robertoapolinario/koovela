import type { Surface } from '../db.ts';

/**
 * Duração das sessões por superfície (spec 003, T015; REQ-IDN-031; data-model.md `session.surface`,
 * `session.idle_expires_at`): tempo máximo de inatividade, renovado a cada refresh.
 */
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const IDLE_TIMEOUT_MS: Readonly<Record<Surface, number>> = {
  consumer_app: 90 * DAY,
  consumer_web: 30 * DAY,
  tenant_web: 12 * HOUR,
  pro_app: 30 * DAY,
  admin_web: 8 * HOUR,
};

export const idleExpiresAt = (surface: Surface, from: Date): Date => new Date(from.getTime() + IDLE_TIMEOUT_MS[surface]);
