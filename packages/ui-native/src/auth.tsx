import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import { useRef, type ComponentRef } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type TextInputProps } from 'react-native';
import { fontFamilyFor } from './fonts.ts';

/** Campos da entrada por OTP (protótipo C02, Figma 5:41), só com tokens (REQ-FND-060/061). */
const px = (v: string) => Number.parseFloat(v);
const c = tokens.color;
const TOUCH = px(tokens.size['touch-target']);

export function TextField({ label, error, testID, ...rest }: TextInputProps & { readonly label: string; readonly error?: string | undefined }) {
  return (
    <View style={s.field}>
      <Text style={s.label} nativeID={`${testID}-label`}>
        {label}
      </Text>
      <TextInput accessibilityLabel={label} aria-invalid={Boolean(error)} placeholderTextColor={c.text.disabled} style={[s.input, error ? s.inputError : null]} testID={testID} {...rest} />
      {error ? (
        <Text accessibilityLiveRegion="polite" style={s.error}>
          {error}
        </Text>
      ) : null}
    </View>
  );
}

/** Seis caixas sobre um único campo numérico (autopreenchimento do SMS e leitores de tela). */
export function OtpInput({ value, onChange, testID = 'otp' }: { readonly value: string; readonly onChange: (v: string) => void; readonly testID?: string }) {
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  return (
    <Pressable accessible={false} onPress={() => ref.current?.focus()} style={s.boxes}>
      {Array.from({ length: 6 }, (_, i) => (
        <View key={i} style={[s.box, i === value.length ? s.boxActive : null]}>
          <Text style={s.digit}>{value[i] ?? ''}</Text>
        </View>
      ))}
      <TextInput
        ref={ref}
        testID={testID}
        accessibilityLabel={t('auth.otp.code')}
        value={value}
        onChangeText={(v) => onChange(v.replace(/\D/g, '').slice(0, 6))}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        autoComplete="sms-otp"
        maxLength={6}
        style={s.hidden}
      />
    </Pressable>
  );
}

export function LinkButton({ label, onPress, disabled = false, testID }: { readonly label: string; readonly onPress: () => void; readonly disabled?: boolean; readonly testID?: string }) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} style={s.link} testID={testID}>
      <Text style={[s.linkText, disabled ? s.muted : null]}>{label}</Text>
    </Pressable>
  );
}

const caption = { fontFamily: fontFamilyFor(500), fontSize: 12, lineHeight: 17, letterSpacing: 0.2 };
const s = StyleSheet.create({
  field: { gap: px(tokens.space['2']) },
  label: { ...caption, color: c.text.secondary },
  input: { minHeight: 48, borderRadius: px(tokens.radius.lg), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.card, paddingHorizontal: px(tokens.space['4']), fontSize: 15, color: c.text.primary },
  inputError: { borderColor: c.feedback.error.DEFAULT },
  error: { ...caption, color: c.feedback.error.DEFAULT },
  boxes: { flexDirection: 'row', gap: px(tokens.space['2']) },
  box: { flex: 1, height: 52, borderRadius: px(tokens.radius.md), borderWidth: 1, borderColor: c.border.default, backgroundColor: c.surface.page, alignItems: 'center', justifyContent: 'center' },
  boxActive: { borderWidth: 2, borderColor: c.surface.brand },
  digit: { fontFamily: fontFamilyFor(600), fontSize: 24, color: c.text.primary },
  hidden: { position: 'absolute', opacity: 0, width: 1, height: 1 },
  link: { minHeight: TOUCH, justifyContent: 'center' },
  linkText: { ...caption, color: c.text.brand },
  muted: { color: c.text.disabled },
});
