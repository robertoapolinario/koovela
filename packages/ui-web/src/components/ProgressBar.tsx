export interface ProgressBarProps {
  /** Quanto já foi feito, de 0 a `max`. */
  readonly value: number;
  readonly max?: number;
  /** Nome acessível da barra. */
  readonly label: string;
  /** compact: barra fina de 64 px numa célula de tabela; block: largura toda (execuções longas). */
  readonly size?: 'compact' | 'block';
  /** Fundo da trilha: neutro (padrão) ou sobre a oliveira da navegação. */
  readonly track?: 'neutral' | 'nav';
  readonly className?: string;
}

/**
 * Barra de progresso (role progressbar) com o preenchimento em surface.brand. A largura do preenchimento é o
 * único estilo calculado em tempo de execução, e por isso fica aqui, no pacote de componentes, e não nas telas.
 */
export function ProgressBar({ value, max = 100, label, size = 'compact', track = 'neutral', className }: ProgressBarProps) {
  const pct = max <= 0 ? 100 : Math.min(100, Math.max(0, (value / max) * 100));
  return (
    <span
      className={className ? `kv-progress ${className}` : 'kv-progress'}
      data-size={size}
      data-track={track}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
    >
      <span className="kv-progress-fill" style={{ inlineSize: `${pct}%` }} />
    </span>
  );
}
