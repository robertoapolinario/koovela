import { t } from '@koovela/i18n';

/** Código de 6 dígitos (Figma W05/C02): um único campo numérico sob seis caixas (autopreenchimento e leitores de tela). */
export function OtpField({ value, onChange, id = 'otp' }: { readonly value: string; readonly onChange: (v: string) => void; readonly id?: string }) {
  return (
    <div className="kv-otp-boxes">
      {Array.from({ length: 6 }, (_, i) => (
        <span key={i} className="kv-otp-box" data-active={i === value.length} aria-hidden="true">
          {value[i] ?? ''}
        </span>
      ))}
      <input
        id={id}
        data-testid="otp"
        aria-label={t('auth.otp.code')}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
      />
    </div>
  );
}
