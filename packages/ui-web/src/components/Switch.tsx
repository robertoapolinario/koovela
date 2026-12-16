import type { ButtonHTMLAttributes } from 'react';

export interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role'> {
  readonly checked: boolean;
  readonly onCheckedChange?: (checked: boolean) => void;
  /** Nome acessível, quando não houver <label> ligado pelo id. */
  readonly label?: string;
}

/** Interruptor (Figma 3:71): role="switch" com aria-checked; ligado em surface.nav, desligado em border.input. */
export function Switch({ checked, onCheckedChange, label, onClick, ...rest }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      className="kv-switch"
      aria-checked={checked}
      aria-label={label}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onCheckedChange?.(!checked);
      }}
      {...rest}
    >
      <span className="kv-switch-thumb" aria-hidden="true" />
    </button>
  );
}
