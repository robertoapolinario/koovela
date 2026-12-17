import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon.tsx';

export type AlertTone = 'info' | 'success' | 'warning' | 'error';

export interface AlertProps {
  readonly tone?: AlertTone;
  /** Sempre com título: o sentido não depende só da cor. */
  readonly title: string;
  readonly children?: ReactNode;
  readonly className?: string;
}

const ICON: Record<AlertTone, IconName> = { info: 'alert', success: 'check', warning: 'alert', error: 'x' };

/**
 * Alerta (Figma 101:232): borda e ícone na cor funcional, texto text.primary sobre o fundo claro.
 * Info e sucesso anunciam com role="status"; alerta e erro com role="alert".
 */
export function Alert({ tone = 'info', title, children, className }: AlertProps) {
  const role = tone === 'warning' || tone === 'error' ? 'alert' : 'status';
  return (
    <div className={className ? `kv-alert ${className}` : 'kv-alert'} data-tone={tone} role={role}>
      <Icon name={ICON[tone]} />
      <div className="kv-alert-body">
        <p className="kv-alert-title">{title}</p>
        {children ? <div className="kv-alert-text">{children}</div> : null}
      </div>
    </div>
  );
}
