import { tokens } from '@koovela/design-tokens';
import { t } from '@koovela/i18n';
import {
  changeBankAccount,
  listPayees,
  registerPayee,
  type PayeeItem,
} from '@koovela/sdk/payments';
import { getMyProProfile } from '@koovela/sdk/workforce';
import { fontFamilyFor } from '@koovela/ui-native/fonts';
import { Text } from '@koovela/ui-native/text';
import { useCallback, useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const c = tokens.color;

type HolderKind = 'pf' | 'pj';
type AccountType = 'checking' | 'savings';

const HOLDER_KINDS: readonly HolderKind[] = ['pf', 'pj'];
const ACCOUNT_TYPES: readonly AccountType[] = ['checking', 'savings'];

interface ProblemLike {
  readonly code?: string;
  readonly detail?: string;
}

/**
 * Cadastro e acompanhamento de recebedor do colaborador no app (Spec 012 US1 T019/T080).
 * Tela nova sem quadro próprio no Figma — registrada em `docs/design/telas-sem-prototipo-012.md`.
 */
export default function ProPayeeScreen() {
  const [professionalId, setProfessionalId] = useState<string>('');
  const [payee, setPayee] = useState<PayeeItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [holderKind, setHolderKind] = useState<HolderKind>('pf');
  const [holderName, setHolderName] = useState('');
  const [holderDocument, setHolderDocument] = useState('');
  const [bankCode, setBankCode] = useState('');
  const [branch, setBranch] = useState('');
  const [account, setAccount] = useState('');
  const [accountDigit, setAccountDigit] = useState('');
  const [accountType, setAccountType] = useState<AccountType>('checking');

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMessage(null);
    try {
      const [profileRes, payeesRes] = await Promise.all([
        getMyProProfile().catch(() => undefined),
        listPayees().catch(() => undefined),
      ]);
      const resolvedProId = profileRes?.status === 200 ? profileRes.data.professional_id : '';
      setProfessionalId(resolvedProId);
      if (profileRes?.status === 200) {
        setHolderName((prev) => prev || profileRes.data.display_name);
      }
      if (!profileRes || profileRes.status !== 200 || !payeesRes || payeesRes.status !== 200) {
        setPayee(null);
        setErrorMessage(t('payments.payee.load_error'));
        return;
      }
      const items = Array.isArray(payeesRes.data?.items) ? payeesRes.data.items : [];
      const current = resolvedProId
        ? (items.find((item) => item.level === 'professional' && item.owner_ref === resolvedProId) ?? null)
        : null;
      setPayee(current);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleRegister() {
    if (busy) return;
    setStatusMessage(null);
    setErrorMessage(null);

    if (
      !professionalId ||
      holderName.trim().length < 2 ||
      holderDocument.trim().length < 11 ||
      bankCode.trim().length < 3 ||
      !branch.trim() ||
      !account.trim()
    ) {
      setErrorMessage(t('payments.payee.validation_required'));
      return;
    }

    setBusy(true);
    try {
      const res = await registerPayee({
        level: 'professional',
        owner_ref: professionalId,
        holder_kind: holderKind,
        holder_name: holderName.trim(),
        holder_document: holderDocument.trim(),
        bank_account: {
          bank_code: bankCode.trim(),
          branch: branch.trim(),
          account: account.trim(),
          ...(accountDigit.trim() ? { account_digit: accountDigit.trim() } : {}),
          type: accountType,
        },
      });
      if (res.status === 201) {
        setStatusMessage(t('payments.payee.registered_ok'));
        await load();
        return;
      }
      const problem = res.data as ProblemLike | undefined;
      setErrorMessage(problem?.detail ?? t('payments.payee.error_generic'));
    } catch {
      setErrorMessage(t('payments.payee.error_generic'));
    } finally {
      setBusy(false);
    }
  }

  async function handleChangeBankAccount() {
    if (!payee || busy) return;
    setStatusMessage(null);
    setErrorMessage(null);

    if (bankCode.trim().length < 3 || !branch.trim() || !account.trim()) {
      setErrorMessage(t('payments.payee.validation_required'));
      return;
    }

    setBusy(true);
    try {
      const res = await changeBankAccount(payee.id, {
        bank_account: {
          bank_code: bankCode.trim(),
          branch: branch.trim(),
          account: account.trim(),
          ...(accountDigit.trim() ? { account_digit: accountDigit.trim() } : {}),
          type: accountType,
        },
      });
      if (res.status === 200) {
        setStatusMessage(t('payments.payee.bank_changed_ok'));
        await load();
        return;
      }
      const problem = res.data as ProblemLike | undefined;
      if (res.status === 403 && problem?.code === 'identity.step_up_required') {
        setErrorMessage(t('payments.payee.step_up_required'));
        return;
      }
      setErrorMessage(problem?.detail ?? t('payments.payee.error_generic'));
    } catch {
      setErrorMessage(t('payments.payee.error_generic'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SafeAreaView style={s.page} testID="screen-pro-payee">
      <ScrollView contentContainerStyle={s.content}>
        <Text accessibilityRole="header" style={s.title}>
          {t('payments.payee.title')}
        </Text>
        <Text style={s.subtitle}>{t('payments.payee.subtitle')}</Text>

        {payee ? (
          <View style={s.card} testID="pro-payee-status-card">
            <Text style={s.label}>{t('payments.payee.current_status')}</Text>
            <Text style={s.statusValue} testID="pro-payee-state">
              {t(`payments.payee.states.${payee.state}`)}
            </Text>
            {payee.reject_reason ? (
              <Text style={s.error} testID="pro-payee-reject-reason">
                {t('payments.payee.reject_reason', { reason: payee.reject_reason })}
              </Text>
            ) : null}
          </View>
        ) : null}

        {statusMessage ? (
          <Text style={s.success} accessibilityRole="alert" testID="pro-payee-notice">
            {statusMessage}
          </Text>
        ) : null}
        {errorMessage ? (
          <Text style={s.error} accessibilityRole="alert" testID="pro-payee-error">
            {errorMessage}
          </Text>
        ) : null}

        <View style={s.card}>
          {payee ? (
            <>
              <Text style={s.sectionTitle}>{t('payments.payee.change_section_title')}</Text>
              <Text style={s.subtitle}>{t('payments.payee.change_notice')}</Text>
            </>
          ) : (
            <>
              <Text style={s.label}>{t('payments.payee.holder_kind_label')}</Text>
              <View style={s.chips}>
                {HOLDER_KINDS.map((kind) => (
                  <Pressable
                    key={kind}
                    accessibilityRole="button"
                    accessibilityState={{ selected: holderKind === kind }}
                    onPress={() => setHolderKind(kind)}
                    style={[s.chip, holderKind === kind && s.chipActive]}
                    testID={`pro-payee-kind-${kind}`}
                  >
                    <Text style={holderKind === kind ? s.chipTextActive : s.chipText}>
                      {t(`payments.payee.holder_kind_${kind}`)}
                    </Text>
                  </Pressable>
                ))}
              </View>

              <Text style={s.label}>{t('payments.payee.holder_name_label')}</Text>
              <TextInput
                accessibilityLabel={t('payments.payee.holder_name_label')}
                value={holderName}
                onChangeText={setHolderName}
                style={s.input}
                testID="pro-payee-holder-name"
              />

              <Text style={s.label}>{t('payments.payee.holder_document_label')}</Text>
              <TextInput
                accessibilityLabel={t('payments.payee.holder_document_label')}
                value={holderDocument}
                onChangeText={setHolderDocument}
                style={s.input}
                testID="pro-payee-holder-document"
              />
            </>
          )}

          <Text style={s.label}>{t('payments.payee.bank_code_label')}</Text>
          <TextInput
            accessibilityLabel={t('payments.payee.bank_code_label')}
            value={bankCode}
            onChangeText={setBankCode}
            keyboardType="number-pad"
            style={s.input}
            testID="pro-payee-bank-code"
          />

          <Text style={s.label}>{t('payments.payee.branch_label')}</Text>
          <TextInput
            accessibilityLabel={t('payments.payee.branch_label')}
            value={branch}
            onChangeText={setBranch}
            style={s.input}
            testID="pro-payee-branch"
          />

          <Text style={s.label}>{t('payments.payee.account_label')}</Text>
          <TextInput
            accessibilityLabel={t('payments.payee.account_label')}
            value={account}
            onChangeText={setAccount}
            style={s.input}
            testID="pro-payee-account"
          />

          <Text style={s.label}>{t('payments.payee.account_digit_label')}</Text>
          <TextInput
            accessibilityLabel={t('payments.payee.account_digit_label')}
            value={accountDigit}
            onChangeText={setAccountDigit}
            style={s.input}
            testID="pro-payee-account-digit"
          />

          <Text style={s.label}>{t('payments.payee.account_type_label')}</Text>
          <View style={s.chips}>
            {ACCOUNT_TYPES.map((type) => (
              <Pressable
                key={type}
                accessibilityRole="button"
                accessibilityState={{ selected: accountType === type }}
                onPress={() => setAccountType(type)}
                style={[s.chip, accountType === type && s.chipActive]}
                testID={`pro-payee-type-${type}`}
              >
                <Text style={accountType === type ? s.chipTextActive : s.chipText}>
                  {t(`payments.payee.account_type_${type}`)}
                </Text>
              </Pressable>
            ))}
          </View>

          <Pressable
            accessibilityRole="button"
            disabled={busy || loading}
            onPress={() => void (payee ? handleChangeBankAccount() : handleRegister())}
            style={s.btn}
            testID="pro-payee-submit"
          >
            <Text style={s.btnText}>
              {busy
                ? t('payments.payee.submitting')
                : payee
                  ? t('payments.payee.submit_change')
                  : t('payments.payee.submit_register')}
            </Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  page: { flex: 1, backgroundColor: c.surface.page },
  content: { padding: 20, gap: 12 },
  title: { fontFamily: fontFamilyFor(700), fontSize: 22, color: c.text.primary },
  sectionTitle: { fontFamily: fontFamilyFor(600), fontSize: 16, color: c.text.primary },
  subtitle: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.secondary },
  card: {
    backgroundColor: c.surface.card,
    borderWidth: 1,
    borderColor: c.border.default,
    borderRadius: 14,
    padding: 14,
    gap: 10,
  },
  label: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text.primary },
  statusValue: { fontFamily: fontFamilyFor(700), fontSize: 16, color: c.text.brand },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    minHeight: 44,
    paddingHorizontal: 14,
    justifyContent: 'center',
    borderRadius: 22,
    borderWidth: 1,
    borderColor: c.border.default,
  },
  chipActive: { backgroundColor: c.surface.brand, borderColor: c.border.brand },
  chipText: { fontFamily: fontFamilyFor(400), fontSize: 14, color: c.text.primary },
  chipTextActive: { fontFamily: fontFamilyFor(600), fontSize: 14, color: c.text['on-brand'] },
  input: {
    fontFamily: fontFamilyFor(400),
    minHeight: 44,
    borderWidth: 1,
    borderColor: c.border.default,
    borderRadius: 10,
    paddingHorizontal: 12,
    color: c.text.primary,
  },
  btn: {
    minHeight: 48,
    backgroundColor: c.surface.brand,
    borderRadius: 10,
    padding: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: { fontFamily: fontFamilyFor(600), fontSize: 15, color: c.text['on-brand'] },
  success: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.feedback.success.DEFAULT },
  error: { fontFamily: fontFamilyFor(500), fontSize: 14, color: c.feedback.error.DEFAULT },
});
