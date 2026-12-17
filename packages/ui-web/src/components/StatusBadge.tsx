import { t } from '@koovela/i18n';

/** Estados do atendimento (Figma 3:57, Selo de status). */
export type AppointmentStatus = 'confirmed' | 'pending' | 'in_service' | 'completed' | 'cancelled' | 'no_show';

export interface StatusBadgeProps {
  readonly status: AppointmentStatus;
  readonly className?: string;
}

/** Selo de status: ponto e texto na cor do estado; o sentido está no texto, não só na cor. */
export function StatusBadge({ status, className }: StatusBadgeProps) {
  return (
    <span className={className ? `kv-status ${className}` : 'kv-status'} data-status={status}>
      {t(`ui.status.${status}`)}
    </span>
  );
}
