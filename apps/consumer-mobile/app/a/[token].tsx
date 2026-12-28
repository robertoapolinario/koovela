/* eslint-disable no-restricted-globals -- link público do aviso: a credencial é o token do link, sem cookie nem CSRF */
/* eslint-disable i18next/no-literal-string */
import { tokens } from '@koovela/design-tokens';
import { apiBaseFromHost } from '@koovela/sdk';
import { useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { Text } from '@koovela/ui-native/text';
import { SafeAreaView } from 'react-native-safe-area-context';
import { fontFamilyFor } from '@koovela/ui-native/fonts';

const c = tokens.color;

interface ManagedAppointment {
  appointment_id: string;
  business_name: string;
  service_name: string;
  starts_at: string;
  timezone: string;
  state: string;
  attendance_confirmed?: boolean;
}

/**
 * T031 (spec 011, REQ-NOT-022): Deep link universal do link de gestão no app do consumidor.
 * Protótipo: Figma uHnkbY8CjhyvGU31WrpKN0 (Link de gestão — app).
 */
export default function ManageLinkAppScreen() {
  const { token } = useLocalSearchParams<{ token: string }>();
  const [data, setData] = useState<ManagedAppointment | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [showCancel, setShowCancel] = useState(false);

  const base = apiBaseFromHost('app.koovela.com', 'https:');

  useEffect(() => {
    if (!token) return;
    setLoading(true);
    void fetch(`${base}/v1/a/${encodeURIComponent(token)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error('Link inválido ou expirado.');
        return (await res.json()) as ManagedAppointment;
      })
      .then((body) => setData(body))
      .catch((err: unknown) =>
        setError(err instanceof Error ? err.message : 'Não foi possível carregar.'),
      )
      .finally(() => setLoading(false));
  }, [token, base]);

  const confirmAttendance = async () => {
    if (!token) return;
    const res = await fetch(`${base}/v1/a/${encodeURIComponent(token)}/confirm-attendance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'app_link' }),
    });
    if (res.ok) {
      setData((prev) => (prev ? { ...prev, attendance_confirmed: true } : prev));
      setStatusMsg('Presença confirmada!');
    }
  };

  const cancelWithOtp = async () => {
    if (!token) return;
    const res = await fetch(`${base}/v1/a/${encodeURIComponent(token)}/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ otp_code: otpCode.trim() }),
    });
    if (res.ok) {
      setData((prev) => (prev ? { ...prev, state: 'CANCELADO_USUARIO' } : prev));
      setStatusMsg('Agendamento cancelado.');
      setShowCancel(false);
    } else {
      setError('Código inválido.');
    }
  };

  return (
    <SafeAreaView style={s.page} testID="screen-C-manage-link">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          Gerenciar agendamento
        </Text>
        {loading && <Text style={s.muted}>Carregando...</Text>}
        {error && <Text style={s.error}>{error}</Text>}
        {statusMsg && <Text style={s.success}>{statusMsg}</Text>}
        {data && (
          <View style={s.card}>
            <Text style={s.service}>{data.service_name}</Text>
            <Text style={s.muted}>{data.business_name}</Text>
            <Text style={s.muted}>
              {new Date(data.starts_at).toLocaleString('pt-BR')}
            </Text>
            {!data.attendance_confirmed && data.state !== 'CANCELADO_USUARIO' && (
              <Pressable
                accessibilityRole="button"
                onPress={() => void confirmAttendance()}
                style={s.primaryBtn}
              >
                <Text style={s.primaryBtnText}>Confirmar presença</Text>
              </Pressable>
            )}
            {data.state !== 'CANCELADO_USUARIO' && (
              <Pressable
                accessibilityRole="button"
                onPress={() => setShowCancel((v) => !v)}
                style={s.secondaryBtn}
              >
                <Text style={s.secondaryBtnText}>Cancelar agendamento</Text>
              </Pressable>
            )}
            {showCancel && (
              <View style={s.otpBox}>
                <Text style={s.muted}>Código de verificação (OTP)</Text>
                <TextInput
                  accessibilityLabel="Código de verificação"
                  keyboardType="number-pad"
                  value={otpCode}
                  onChangeText={setOtpCode}
                  placeholder="000000"
                  style={s.input}
                />
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void cancelWithOtp()}
                  style={s.primaryBtn}
                >
                  <Text style={s.primaryBtnText}>Confirmar cancelamento</Text>
                </Pressable>
              </View>
            )}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 16, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  muted: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  error: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.brand },
  success: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.brand },
  card: {
    backgroundColor: c.surface.card,
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: c.border.default,
    gap: 10,
  },
  service: { fontFamily: fontFamilyFor(600), fontSize: 17, color: c.text.primary },
  primaryBtn: {
    backgroundColor: c.surface.brand,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryBtnText: { fontFamily: fontFamilyFor(600), color: c.text['on-brand'], fontSize: 14 },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: c.border.default,
    borderRadius: 8,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryBtnText: { fontFamily: fontFamilyFor(600), color: c.text.primary, fontSize: 14 },
  otpBox: { gap: 8, marginTop: 8 },
  input: {
    borderWidth: 1,
    borderColor: c.border.default,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: c.text.primary,
  },
});
