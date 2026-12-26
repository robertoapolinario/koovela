import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  createPaymentRequest,
  recordOnSitePayment,
  voidOnSitePayment,
  type OnSitePaymentResponse,
  type ProblemResponse,
} from '@koovela/sdk/payments';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useLocalSearchParams } from 'expo-router';
import { useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { parseBrlToCents } from '../../src/payments/brl.ts';

const c = tokens.color;

const METHODS = ['on_site_cash', 'on_site_card_terminal', 'on_site_pix', 'on_site_other'] as const;
type OnSiteMethod = (typeof METHODS)[number];

const REQUEST_KINDS = ['remainder', 'difference'] as const;
type RequestKind = (typeof REQUEST_KINDS)[number];

/**
 * K02 · Pagamento do atendimento (spec 012 US4, T038/T080): registro no local em até 15 s (SC-008), anulação
 * (REQ-PAG-031) e pedido de pagamento pelo app (REQ-PAG-026). Só mostra sucesso depois da resposta da API.
 */
export default function ProOnSitePaymentScreen() {
  const { appointment_id: appointmentId } = useLocalSearchParams<{ appointment_id?: string }>();
  const [method, setMethod] = useState<OnSiteMethod>('on_site_cash');
  const [amount, setAmount] = useState('');
  const [requestKind, setRequestKind] = useState<RequestKind>('remainder');
  const [busy, setBusy] = useState<'record' | 'void' | 'request' | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastPayment, setLastPayment] = useState<OnSitePaymentResponse | null>(null);

  // Mesma chave enquanto os dados não mudarem: tocar de novo após uma falha de rede não registra duas vezes.
  const attempt = useRef<{ readonly signature: string; readonly key: string } | null>(null);

  async function run(kind: 'record' | 'void' | 'request', action: () => Promise<void>) {
    if (busy) return;
    setStatus(null);
    setError(null);
    setBusy(kind);
    try {
      await action();
    } catch {
      setError(t('payments.on_site.error_generic'));
    } finally {
      setBusy(null);
    }
  }

  function validInput(): { readonly appointmentId: string; readonly amount: { readonly amount_cents: ReturnType<typeof Number>; readonly currency: 'BRL' } } | null {
    if (!appointmentId) {
      setError(t('payments.on_site.missing_appointment'));
      return null;
    }
    const cents = parseBrlToCents(amount);
    if (cents === null || cents <= 0n) {
      setError(t('payments.on_site.validation_amount'));
      return null;
    }
    return { appointmentId, amount: { amount_cents: Number(cents), currency: 'BRL' } };
  }

  function showProblem(data: unknown) {
    const problem = data as ProblemResponse | undefined;
    setError(
      problem?.code === 'payments.void_owner_only'
        ? t('payments.on_site.void_owner_only')
        : (problem?.detail ?? t('payments.on_site.error_generic')),
    );
  }

  const record = () =>
    run('record', async () => {
      const input = validInput();
      if (!input) return;
      const signature = `${input.appointmentId}:${method}:${input.amount.amount_cents}`;
      if (attempt.current?.signature !== signature) {
        attempt.current = {
          signature,
          key: `pro-on-site-${input.appointmentId}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        };
      }
      const res = await recordOnSitePayment(
        input.appointmentId,
        { method, amount: input.amount },
        { headers: { 'Idempotency-Key': attempt.current.key } },
      );
      if (res.status !== 201) return showProblem(res.data);
      attempt.current = null;
      setLastPayment(res.data);
      setStatus(t('payments.on_site.recorded_ok', { method: t(`payments.on_site.methods.${method}`), amount }));
    });

  const requestByApp = () =>
    run('request', async () => {
      const input = validInput();
      if (!input) return;
      const res = await createPaymentRequest({
        appointment_id: input.appointmentId,
        kind: requestKind,
        amount: input.amount,
      });
      if (res.status !== 201) return showProblem(res.data);
      setStatus(
        t('payments.on_site.request_ok', { kind: t(`payments.on_site.request_kind_${requestKind}`), amount }),
      );
    });

  const voidLast = () =>
    run('void', async () => {
      if (!lastPayment) return;
      const res = await voidOnSitePayment(lastPayment.payment_id);
      if (res.status !== 200) return showProblem(res.data);
      setLastPayment(null);
      setStatus(t('payments.on_site.voided_ok', { payment_id: res.data.payment_id }));
    });

  return (
    <SafeAreaView style={s.page} testID="screen-K02-payment">
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        <Text accessibilityRole="header" style={s.title}>
          {t('payments.on_site.title')}
        </Text>
        <Text style={s.subtitle}>{t('payments.on_site.subtitle')}</Text>

        <Choices
          label={t('payments.on_site.method_group_label')}
          options={METHODS.map((key) => ({ key, label: t(`payments.on_site.methods.${key}`) }))}
          selected={method}
          onSelect={setMethod}
        />

        <Text style={s.label}>{t('payments.on_site.amount_label')}</Text>
        <TextInput
          accessibilityLabel={t('payments.on_site.amount_label')}
          value={amount}
          onChangeText={setAmount}
          keyboardType="decimal-pad"
          style={s.input}
          testID="k02-payment-amount"
        />

        <Pressable
          accessibilityRole="button"
          disabled={busy !== null}
          onPress={() => void record()}
          style={s.primaryBtn}
          testID="k02-payment-record"
        >
          <Text style={s.primaryBtnText}>
            {t(busy === 'record' ? 'payments.on_site.recording' : 'payments.on_site.record_btn')}
          </Text>
        </Pressable>

        <Choices
          label={t('payments.on_site.request_kind_label')}
          options={REQUEST_KINDS.map((key) => ({ key, label: t(`payments.on_site.request_kind_${key}`) }))}
          selected={requestKind}
          onSelect={setRequestKind}
        />
        <Pressable
          accessibilityRole="button"
          disabled={busy !== null}
          onPress={() => void requestByApp()}
          style={s.secondaryBtn}
          testID="k02-payment-request"
        >
          <Text style={s.secondaryBtnText}>
            {t(busy === 'request' ? 'payments.on_site.requesting' : 'payments.on_site.request_btn')}
          </Text>
        </Pressable>

        {lastPayment ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy !== null}
            onPress={() => void voidLast()}
            style={s.secondaryBtn}
            testID="k02-payment-void"
          >
            <Text style={s.secondaryBtnText}>
              {t(busy === 'void' ? 'payments.on_site.voiding' : 'payments.on_site.void_btn')}
            </Text>
          </Pressable>
        ) : null}

        {error ? (
          <Text accessibilityRole="alert" style={s.error} testID="k02-payment-error">
            {error}
          </Text>
        ) : null}
        {status ? (
          <Text accessibilityLiveRegion="polite" style={s.status} testID="k02-payment-status">
            {status}
          </Text>
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

interface ChoicesProps<K extends string> {
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly key: K; readonly label: string }>;
  readonly selected: K;
  readonly onSelect: (key: K) => void;
}

function Choices<K extends string>({ label, options, selected, onSelect }: ChoicesProps<K>) {
  return (
    <>
      <Text style={s.label}>{label}</Text>
      <View style={s.choices}>
        {options.map((o) => {
          const active = o.key === selected;
          return (
            <Pressable
              key={o.key}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              onPress={() => onSelect(o.key)}
              style={[s.chip, active && s.chipActive]}
              testID={`k02-choice-${o.key}`}
            >
              <Text style={active ? s.chipTextActive : s.chipText}>{o.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 20, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, paddingHorizontal: 14, justifyContent: 'center', borderRadius: 22, borderWidth: 1, borderColor: c.border.default },
  chipActive: { backgroundColor: c.surface.brand, borderColor: c.border.brand },
  chipText: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  chipTextActive: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text['on-brand'] },
  label: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  input: { fontFamily: fontFamilyFor(400), minHeight: 44, borderWidth: 1, borderColor: c.border.default, borderRadius: 8, paddingHorizontal: 12, fontSize: 16, color: c.text.primary },
  primaryBtn: { minHeight: 48, backgroundColor: c.surface.brand, borderRadius: 8, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16 },
  primaryBtnText: { fontFamily: fontFamilyFor(600), color: c.text['on-brand'], fontSize: 15 },
  secondaryBtn: { minHeight: 48, borderWidth: 1, borderColor: c.border.default, borderRadius: 8, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 16 },
  secondaryBtnText: { fontFamily: fontFamilyFor(600), color: c.text.primary, fontSize: 15 },
  status: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.feedback.success.DEFAULT },
  error: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.feedback.error.DEFAULT },
});
