import { useEffect, useState } from 'react';
import { t } from '@koovela/i18n';
import { getMyProProfile, type SelfProProfile } from '@koovela/sdk/workforce';
import { PayeeForm } from '../../components/payments/PayeeForm.tsx';

/** KD7 · Recebedor do colaborador para a comissão via split (spec 012 US1, T019/T080). */
export const meta = () => [{ title: `${t('payments.payee.title')} · Koovela` }];

export default function ProProfilePayeePage() {
  const [profile, setProfile] = useState<SelfProProfile | null>();

  useEffect(() => {
    void getMyProProfile()
      .catch(() => undefined)
      .then((r) => setProfile(r?.status === 200 ? r.data : null));
  }, []);

  return (
    <section className="kv-form-page" data-screen-code="KD7">
      <h1>{t('payments.payee.title')}</h1>
      <p>{t('payments.payee.subtitle')}</p>
      <PayeeForm
        level="professional"
        ownerRef={profile === undefined ? undefined : (profile?.professional_id ?? null)}
        defaultHolderKind="pf"
        defaultHolderName={profile?.display_name}
      />
    </section>
  );
}
