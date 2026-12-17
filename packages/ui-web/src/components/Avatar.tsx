export type AvatarSize = 32 | 40 | 56 | 88;

export interface AvatarProps {
  /** Nome completo: vira o nome acessível e as iniciais (duas letras). */
  readonly name: string;
  readonly size?: AvatarSize;
  readonly className?: string;
}

/** Iniciais do nome: primeira letra do primeiro e do último nome. */
export function initials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  const first = parts[0]?.[0] ?? '';
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? '') : '';
  return (first + last).toLocaleUpperCase('pt-BR');
}

/** Avatar (Figma 3:66): iniciais em text.brand sobre surface.brand-subtle; tamanhos 32, 40, 56 e 88. */
export function Avatar({ name, size = 32, className }: AvatarProps) {
  return (
    <span className={className ? `kv-avatar ${className}` : 'kv-avatar'} data-size={size} role="img" aria-label={name}>
      <span aria-hidden="true">{initials(name)}</span>
    </span>
  );
}
