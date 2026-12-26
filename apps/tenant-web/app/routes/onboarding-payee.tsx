import { t } from '@koovela/i18n';
import { useCurrentBusiness } from '../business.ts';
import { PayeeForm } from '../components/payments/PayeeForm.tsx';

/** O05 · Recebedor do estabelecimento (Figma O05; spec 012 US1, T019/T080). */
export const meta = () => [{ title: `${t('payments.payee.business_title')} · Koovela` }];

export default function OnboardingPayeePage() {
  const { business } = useCurrentBusiness();
  return (
    <section className="kv-form-page" data-screen-code="O05">
      <h1>{t('payments.payee.business_title')}</h1>
      <p>{t('payments.payee.business_subtitle')}</p>
      <PayeeForm
        level="business"
        ownerRef={business === undefined ? undefined : (business?.business_id ?? null)}
        defaultHolderKind="pj"
      />
    </section>
  );
}
