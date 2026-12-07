import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { t } from '@koovela/i18n';
import {
  createManualAppointment,
  searchTenantClients,
  type TenantClientSearchResponseItemsItem,
} from '@koovela/sdk/appointments';
import { listServices } from '@koovela/sdk/catalog';
import { listProfessionals } from '@koovela/sdk/workforce';
import { Button } from '@koovela/ui-web';
import { problemDetail, useCurrentBusiness } from '../business.ts';

export function meta() {
  return [{ title: 'Novo agendamento manual · Koovela' }];
}

/**
 * P05 · Novo agendamento manual pela recepção/equipe (Spec 009; REQ-AGE-040/041/042):
 * busca cliente por nome ou telefone HMAC, pré-cadastro sem OTP, encaixe fora do horário com justificativa
 * e confirmação explícita quando excede o limite de 5 futuros do cliente.
 */
export default function ManualBooking() {
  const navigate = useNavigate();
  const { business, branches } = useCurrentBusiness();
  const [branchId, setBranchId] = useState('');
  const [itemId, setItemId] = useState('');
  const [proId, setProId] = useState('');
  const [startLocal, setStartLocal] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [clients, setClients] = useState<TenantClientSearchResponseItemsItem[]>([]);
  const [consumerId, setConsumerId] = useState('');
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [note, setNote] = useState('');
  const [useOverride, setUseOverride] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [exceedLimit, setExceedLimit] = useState(false);
  const [services, setServices] = useState<{ service_id: string; name: string }[]>([]);
  const [pros, setPros] = useState<{ professional_id: string; display_name: string }[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!branchId && branches[0]?.branch_id) setBranchId(branches[0].branch_id);
  }, [branches, branchId]);

  useEffect(() => {
    if (!business) return;
    void listServices({ business_id: business.business_id }).then((r) => {
      if (r.status === 200) {
        const list = (r.data as unknown as { items: { service_id: string; name: string }[] }).items;
        setServices(list);
        if (list[0]) setItemId(list[0].service_id);
      }
    });
    void listProfessionals({ business_id: business.business_id }).then((r) => {
      if (r.status === 200) {
        const list = (r.data as unknown as { items: { professional_id: string; display_name: string }[] }).items;
        setPros(list);
        if (list[0]) setProId(list[0].professional_id);
      }
    });
  }, [business]);

  async function doSearch() {
    if (searchQ.trim().length < 2) return;
    const r = await searchTenantClients({ q: searchQ.trim() });
    if (r.status === 200) setClients(r.data.items);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!branchId || !itemId || !startLocal) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const r = await createManualAppointment(
        {
          branch_id: branchId,
          item_kind: 'service',
          item_id: itemId,
          professional_id: proId || null,
          start: new Date(startLocal).toISOString(),
          ...(consumerId
            ? { consumer_id: consumerId }
            : { new_consumer: { name: newName.trim(), phone: newPhone.trim() } }),
          note: note.trim() || null,
          override: useOverride ? { reason: overrideReason.trim() } : null,
          exceed_future_limit: exceedLimit,
        },
        { headers: { 'Idempotency-Key': crypto.randomUUID() } },
      );
      if (r.status === 201) {
        void navigate('/agenda');
      } else {
        setErrorMsg(problemDetail(r.data, 'Não foi possível criar o agendamento manual.'));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="kv-panel kv-stack" data-screen-code="P05">
      <p>
        <Link to="/agenda" className="kv-auth-link">
          {t('appointments.back_to_agenda')}
        </Link>
      </p>
      <h1>{t('appointments.manual_title')}</h1>

      <form className="kv-stack" onSubmit={(e) => void submit(e)}>
        <div className="kv-row">
          <label className="kv-field">
            <span>{t('appointments.branch')}</span>
            <select className="kv-select" value={branchId} onChange={(e) => setBranchId(e.target.value)}>
              {branches.map((b) => (
                <option key={b.branch_id} value={b.branch_id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-field">
            <span>{t('appointments.service')}</span>
            <select className="kv-select" value={itemId} onChange={(e) => setItemId(e.target.value)}>
              {services.map((s) => (
                <option key={s.service_id} value={s.service_id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-field">
            <span>{t('appointments.professional_label')}</span>
            <select className="kv-select" value={proId} onChange={(e) => setProId(e.target.value)}>
              <option value="">{t('appointments.no_preference')}</option>
              {pros.map((p) => (
                <option key={p.professional_id} value={p.professional_id}>
                  {p.display_name}
                </option>
              ))}
            </select>
          </label>
          <label className="kv-field">
            <span>{t('appointments.date_and_time')}</span>
            <input
              type="datetime-local"
              className="kv-input"
              required
              value={startLocal}
              onChange={(e) => setStartLocal(e.target.value)}
            />
          </label>
        </div>

        <fieldset className="kv-panel kv-stack">
          <legend>{t('appointments.client_legend')}</legend>
          <div className="kv-row">
            <label className="kv-field">
              <span>{t('appointments.search_client_label')}</span>
              <input
                type="text"
                className="kv-input"
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
              />
            </label>
            <Button type="button" variant="secondary" onClick={() => void doSearch()}>
              {t('appointments.search_client_btn')}
            </Button>
          </div>
          {clients.length > 0 ? (
            <label className="kv-field">
              <span>{t('appointments.search_results_label')}</span>
              <select className="kv-select" value={consumerId} onChange={(e) => setConsumerId(e.target.value)}>
                <option value="">{t('appointments.new_client_below')}</option>
                {clients.map((c) => (
                  <option key={c.consumer_id} value={c.consumer_id}>
                    {c.display_name} {c.pre_registered ? t('appointments.pre_registered_tag') : ''}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {!consumerId ? (
            <div className="kv-row">
              <label className="kv-field">
                <span>{t('appointments.new_client_name')}</span>
                <input type="text" className="kv-input" value={newName} onChange={(e) => setNewName(e.target.value)} />
              </label>
              <label className="kv-field">
                <span>{t('appointments.phone')}</span>
                <input type="tel" className="kv-input" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
              </label>
            </div>
          ) : null}
        </fieldset>

        <label className="kv-field">
          <span>{t('appointments.secret_note_label')}</span>
          <textarea className="kv-input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>

        <label className="kv-row">
          <input type="checkbox" checked={useOverride} onChange={(e) => setUseOverride(e.target.checked)} />
          <span>{t('appointments.override_toggle')}</span>
        </label>
        {useOverride ? (
          <label className="kv-field">
            <span>{t('appointments.override_reason')}</span>
            <input
              type="text"
              className="kv-input"
              minLength={5}
              maxLength={500}
              required
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
            />
          </label>
        ) : null}

        <label className="kv-row">
          <input type="checkbox" checked={exceedLimit} onChange={(e) => setExceedLimit(e.target.checked)} />
          <span>{t('appointments.exceed_limit_toggle')}</span>
        </label>

        {errorMsg ? (
          <p role="alert" className="kv-danger">
            {errorMsg}
          </p>
        ) : null}

        <Button type="submit" variant="primary" disabled={busy}>
          {t('appointments.create_confirmed_btn')}
        </Button>
      </form>
    </section>
  );
}
