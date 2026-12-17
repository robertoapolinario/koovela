/* eslint-disable i18next/no-literal-string */
import { tokens } from '@koovela/design-tokens';
import { useState } from 'react';
import { Pressable, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;

type OnSiteMethod = 'on_site_cash' | 'on_site_card_terminal' | 'on_site_pix' | 'on_site_other';

const METHODS: ReadonlyArray<{ readonly key: OnSiteMethod; readonly label: string }> = [
  { key: 'on_site_cash', label: 'Dinheiro' },
  { key: 'on_site_card_terminal', label: 'Maquininha' },
  { key: 'on_site_pix', label: 'Pix direto' },
  { key: 'on_site_other', label: 'Outro' },
];

/**
 * K02 (Spec 012 US4 T038): Registro rápido no check-out (meta ≤ 15 s, SC-008)
 * e envio de pedido de pagamento do restante/diferença pelo app.
 */
export default function ProOnSitePaymentScreen() {
  const [method, setMethod] = useState<OnSiteMethod>('on_site_cash');
  const [amount, setAmount] = useState('100,00');
  const [status, setStatus] = useState<string | null>(null);

  return (
    <View style={s.container} accessibilityLabel="K02 Pagamento no check-out">
      <Text style={s.title}>Pagamento no check-out</Text>
      <Text style={s.subtitle}>Escolha o meio recebido ou envie pedido pelo app.</Text>

      <View style={s.methods}>
        {METHODS.map((m) => (
          <Pressable
            key={m.key}
            accessibilityRole="button"
            accessibilityState={{ selected: method === m.key }}
            onPress={() => setMethod(m.key)}
            style={[s.chip, method === m.key && s.chipActive]}
          >
            <Text style={method === m.key ? s.chipTextActive : s.chipText}>{m.label}</Text>
          </Pressable>
        ))}
      </View>

      <Text style={s.label}>Valor (R$)</Text>
      <TextInput
        accessibilityLabel="Valor em reais"
        value={amount}
        onChangeText={setAmount}
        keyboardType="decimal-pad"
        style={s.input}
      />

      <Pressable
        accessibilityRole="button"
        onPress={() =>
          setStatus(`Recebido (${METHODS.find((m) => m.key === method)?.label}): R$ ${amount}`)
        }
        style={s.primaryBtn}
      >
        <Text style={s.primaryBtnText}>Registrar pagamento no local</Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        onPress={() => setStatus(`Pedido pelo app enviado: R$ ${amount}`)}
        style={s.secondaryBtn}
      >
        <Text style={s.secondaryBtnText}>Cobrar restante pelo app</Text>
      </Pressable>

      {status ? <Text style={s.status}>{status}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  container: { flex: 1, padding: 20, gap: 12, backgroundColor: c.surface.page },
  title: { fontFamily: fontFamilyFor(700), fontSize: 20, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  methods: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 22, borderWidth: 1, borderColor: c.border.default },
  chipActive: { backgroundColor: c.surface.brand, borderColor: c.border.brand },
  chipText: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  chipTextActive: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.surface.card },
  label: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  input: { fontFamily: fontFamilyFor(400), minHeight: 44, borderWidth: 1, borderColor: c.border.default, borderRadius: 8, paddingHorizontal: 12, fontSize: 16, color: c.text.primary },
  primaryBtn: { minHeight: 48, backgroundColor: c.surface.brand, borderRadius: 8, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16 },
  primaryBtnText: { fontFamily: fontFamilyFor(600), color: c.surface.card, fontSize: 15 },
  secondaryBtn: { minHeight: 48, borderWidth: 1, borderColor: c.border.default, borderRadius: 8, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16 },
  secondaryBtnText: { fontFamily: fontFamilyFor(600), color: c.text.primary, fontSize: 15 },
  status: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.feedback.success.DEFAULT },
});
