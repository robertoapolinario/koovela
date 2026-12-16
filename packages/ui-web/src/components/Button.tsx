import { Slot } from '@radix-ui/react-slot';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: 'primary' | 'secondary' | 'ghost' | 'dark';
  /** md: 44 px (alvo de toque mínimo); lg: 52 px, para mobile e ação principal da tela. */
  readonly size?: 'md' | 'lg';
  readonly loading?: boolean;
  readonly asChild?: boolean;
  readonly children: ReactNode;
}

/** Botão (Figma 3:19): primário, secundário, fantasma e escuro, em pílula. Estados: hover, focus, disabled, loading (tokens state.*). */
export function Button({ variant = 'primary', size = 'md', loading = false, asChild = false, children, ...rest }: ButtonProps) {
  const Comp = asChild ? Slot : 'button';
  return (
    <Comp className="kv-button" data-variant={variant} data-size={size} aria-busy={loading || undefined} {...rest}>
      {children}
    </Comp>
  );
}
