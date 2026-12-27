import { Icon } from './Icon.tsx';

const STARS = [1, 2, 3, 4, 5] as const;

export interface StarsProps {
  readonly value: number;
  /** Nome acessível, com a nota por extenso. */
  readonly label: string;
}

/** Nota em estrelas, só para leitura (P24 202:16956, G30 203:12891). */
export function Stars({ value, label }: StarsProps) {
  return (
    <span className="kv-stars" role="img" aria-label={label}>
      {STARS.map((n) => (
        <span key={n} data-on={n <= Math.round(value)}>
          <Icon name="star" />
        </span>
      ))}
    </span>
  );
}
