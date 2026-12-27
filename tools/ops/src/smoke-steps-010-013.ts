import { randomUUID } from 'node:crypto';
import { buildPspWebhook } from './psp-webhook.ts';

/**
 * Passos das specs 010 (política e falta), 011 (central de avisos), 012 (checkout) e 013 (séries) do
 * `ops:smoke`. Regra dos resultados:
 *   - `skip` só quando o passo depende de algo que esta execução não tem (flag desligada, provedor
 *     externo, segredo do provedor simulado, espera longa não pedida), sempre com o motivo;
 *   - o resto que não acontecer como esperado é `fail`, inclusive domínio não carregado (404).
 */
export class SmokeSkip extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SmokeSkip';
  }
}

export interface SmokeResponse {
  readonly status: number;
  readonly data: unknown;
}

export interface BookingExtrasContext {
  req(path: string, init?: { method?: string; token?: string; body?: unknown; idemKey?: string; headers?: Record<string, string>; rawBody?: string }): Promise<SmokeResponse>;
  step(spec: string, name: string, fn: () => Promise<string>): Promise<boolean>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
  readonly flags: Readonly<Record<string, unknown>>;
  readonly staffToken: string;
  readonly consumerToken: string;
  readonly tenantId: string;
  readonly businessId: string;
  readonly branchId: string;
  readonly serviceId: string;
  readonly professionalId: string;
  readonly slug: string;
  readonly fromDate: string;
  /** Espera real de cerca de 10 minutos para registrar uma falta (só com `--with-no-show`). */
  readonly withNoShow: boolean;
  /** Segredo do provedor simulado, para assinar a aprovação do recebedor. Nunca vai para o relatório. */
  readonly pspWebhookSecret?: string | undefined;
}

const LATE_FEE_PCT = 50;
const PRICE_CENTS = 8000;
const DEPOSIT_CENTS = 2000;
const GRACE_MINUTES = 5;
const APPROVED_CARD = 'tok_fake_visa_4242_smoke';
const REFUSED_CARD = 'tok_refuse';

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(obj) : []);
const codeOf = (r: SmokeResponse): string => String(obj(r.data).code ?? '');

function describe(r: SmokeResponse): string {
  const d = obj(r.data);
  return [String(r.status), d.code, d.detail].filter((x) => typeof x === 'string' && x).join(' · ');
}

function expectStatus(r: SmokeResponse, what: string, ...ok: number[]): Record<string, unknown> {
  if (!ok.includes(r.status)) throw new Error(`${what} falhou (${describe(r)})`);
  return obj(r.data);
}

export async function runBookingExtras(ctx: BookingExtrasContext): Promise<void> {
  const { req, step, sleep, staffToken, consumerToken } = ctx;
  const requireFlag = (key: string) => {
    if (ctx.flags[key] !== true) throw new SmokeSkip(`flag ${key} desligada em G09`);
  };
  const staff = (path: string, body?: unknown, method?: string) => req(path, { token: staffToken, idemKey: `smoke-${randomUUID()}`, ...(body !== undefined ? { body } : {}), ...(method ? { method } : {}) });
  const consumer = (path: string, body?: unknown, idemKey = `smoke-${randomUUID()}`) => req(path, { token: consumerToken, idemKey, ...(body !== undefined ? { body } : {}) });

  async function poll<T>(tries: number, everyMs: number, probe: () => Promise<T | undefined>): Promise<T | undefined> {
    for (let i = 0; i < tries; i++) {
      const found = await probe();
      if (found !== undefined) return found;
      if (i < tries - 1) await sleep(everyMs);
    }
    return undefined;
  }

  /** Reserva e confirma o primeiro horário ainda livre. */
  async function book(): Promise<Record<string, unknown>> {
    const qs = new URLSearchParams({ branch_id: ctx.branchId, item_kind: 'service', item_id: ctx.serviceId, from: ctx.fromDate, days: '3' });
    const av = expectStatus(await req(`/v1/public/${ctx.slug}/availability?${qs.toString()}`), 'availability', 200);
    const start = list(av.days).flatMap((d) => list(d.starts)).map((s) => String(s.start ?? '')).find(Boolean);
    if (!start) throw new Error('Nenhum horário livre para o passo.');
    const draft = expectStatus(
      await consumer(`/v1/consumer/businesses/${ctx.slug}/appointments`, { branch_id: ctx.branchId, item_kind: 'service', item_id: ctx.serviceId, professional_id: ctx.professionalId, start, channel: 'consumer_app' }),
      'createDraft',
      201,
    );
    return expectStatus(await consumer(`/v1/consumer/appointments/${String(draft.appointment_id)}/confirm`, { note: 'Smoke automatizado' }), 'confirm', 200);
  }

  async function bookConfirmed(): Promise<Record<string, unknown>> {
    const appt = await book();
    if (appt.state !== 'CONFIRMADO') throw new Error(`Esperava CONFIRMADO, recebeu ${String(appt.state)}`);
    return appt;
  }

  async function cancel(appointmentId: string): Promise<void> {
    const r = expectStatus(await consumer(`/v1/consumer/appointments/${appointmentId}/cancel`, { reason: 'Limpeza smoke' }), 'cancel', 200);
    if (r.state !== 'CANCELADO_USUARIO') throw new Error(`cancel devolveu o estado ${String(r.state)}`);
  }

  const putPolicy = async (extra: Record<string, unknown>) =>
    expectStatus(await staff('/v1/tenant/policy', { business_id: ctx.businessId, free_reschedule_hours: 0, grace_minutes: GRACE_MINUTES, fee_form: 'record_only', ...extra }, 'PUT'), 'PUT /v1/tenant/policy', 200);

  let policyOn = false;
  await step('010', 'policy-shown-and-late-cancel', async () => {
    requireFlag('scheduling.policy');
    await putPolicy({ free_cancel_hours: 168, late_cancel_fee_pct: LATE_FEE_PCT, no_show_fee_pct: 100 });
    policyOn = true;
    const appt = await bookConfirmed();
    const id = String(appt.appointment_id);
    const text = String(obj(appt.policy_consequences).text ?? '');
    if (!text.includes(`multa de ${LATE_FEE_PCT}%`)) throw new Error(`O agendamento não mostra a política gravada (texto: "${text}")`);
    const early = await staff(`/v1/tenant/appointments/${id}/no-show`, {});
    if (early.status !== 409 || codeOf(early) !== 'scheduling.no_show_too_early') throw new Error(`Falta antes da hora deveria ser recusada, recebeu ${describe(early)}`);
    await cancel(id);
    return `política com multa de ${LATE_FEE_PCT}% visível, falta antecipada recusada, cancelamento tardio aceito`;
  });

  await step('013', 'series-create-and-end', async () => {
    requireFlag('scheduling.series');
    const appt = await bookConfirmed();
    const series = expectStatus(
      await consumer(`/v1/consumer/appointments/${String(appt.appointment_id)}/series`, { frequency: 'weekly', ends: 'after_n', after_n: 4, payment_mode: 'on_site' }),
      'criar série',
      201,
    );
    const seriesId = String(series.series_id ?? '');
    if (list(series.occurrences).length !== 4) throw new Error(`Esperava 4 vezes na série, recebeu ${list(series.occurrences).length}`);
    const mine = expectStatus(await consumer('/v1/consumer/series'), 'listar séries do consumidor', 200);
    if (!list(mine.items).some((s) => s.series_id === seriesId)) throw new Error('A série não apareceu para o consumidor.');
    const branch = expectStatus(await staff(`/v1/tenant/series?branch_id=${ctx.branchId}`), 'listar séries da filial', 200);
    if (!list(branch.items).some((s) => s.series_id === seriesId)) throw new Error('A série não apareceu no painel.');
    if (policyOn) {
      const unaware = await consumer(`/v1/series/${seriesId}/end`, {});
      if (unaware.status !== 409 || codeOf(unaware) !== 'series.fees_ack_required') throw new Error(`Encerrar com multa deveria pedir a ciência, recebeu ${describe(unaware)}`);
    }
    const ended = expectStatus(await consumer(`/v1/series/${seriesId}/end`, { fees_ack: true }), 'encerrar série', 200);
    if (ended.state !== 'ended') throw new Error(`Esperava a série encerrada, recebeu ${String(ended.state)}`);
    return `series=${seriesId} (4 vezes, listada nos dois lados, encerrada)`;
  });

  await step('011', 'inbox-notices', async () => {
    requireFlag('notification.enabled');
    const inbox = async () => list(expectStatus(await consumer('/v1/consumer/inbox'), 'central de avisos', 200).items).filter((i) => i.tenant_id === ctx.tenantId);
    const seen = new Set((await inbox()).map((i) => i.inbox_item_id));
    const arrived = (type: string) => poll(45, 1000, async () => (await inbox()).find((i) => !seen.has(i.inbox_item_id) && i.type_code === type));
    const appt = await bookConfirmed();
    if (!(await arrived('appointment_confirmed'))) throw new Error('O aviso de agendamento confirmado não chegou à central em 45 s (conferir workers e a fila).');
    await cancel(String(appt.appointment_id));
    if (!(await arrived('appointment_cancelled'))) throw new Error('O aviso de cancelamento não chegou à central em 45 s (conferir workers e a fila).');
    return 'confirmação e cancelamento na central de avisos; e-mail, push e WhatsApp dependem de provedor externo e não foram conferidos';
  });

  await step('012', 'checkout-deposit', async () => {
    requireFlag('scheduling.policy');
    requireFlag('payments.enabled');
    const registered = await staff('/v1/tenant/payees', {
      level: 'business',
      owner_ref: ctx.businessId,
      holder_kind: 'pj',
      holder_name: 'Estudio Smoke Sintetico',
      holder_document: '11222333000181',
      bank_account: { bank_code: '001', branch: '0001', account: '12345', account_digit: '6', type: 'checking' },
    });
    if (codeOf(registered) === 'payments.psp_unavailable') throw new SmokeSkip('provedor de pagamento indisponível neste ambiente');
    const payee = expectStatus(registered, 'cadastrar recebedor', 201);
    if (payee.state !== 'active') {
      if (!ctx.pspWebhookSecret) throw new SmokeSkip('recebedor em análise: a aprovação vem do provedor; informe SMOKE_PSP_WEBHOOK_SECRET para simular');
      const hook = buildPspWebhook({ type: 'payee.active', tenantId: ctx.tenantId, payload: { pspRecipientRef: String(payee.psp_recipient_ref) }, secret: ctx.pspWebhookSecret, now: ctx.now() });
      expectStatus(await req(hook.path, { method: 'POST', rawBody: hook.rawBody, headers: hook.headers }), 'aprovação simulada do recebedor', 200);
    }
    await putPolicy({
      free_cancel_hours: 0,
      late_cancel_fee_pct: 0,
      no_show_fee_pct: 0,
      deposit: { kind: 'fixed', value: DEPOSIT_CENTS, payment_minutes: 10 },
      service_deposit_modes: [{ service_id: ctx.serviceId, mode: 'all' }],
    });
    const appt = await book();
    if (appt.state !== 'PENDENTE_PAGAMENTO') throw new Error(`Com sinal exigido, esperava PENDENTE_PAGAMENTO, recebeu ${String(appt.state)}`);
    const id = String(appt.appointment_id);
    const pay = (card: string, idemKey?: string) => consumer(`/v1/consumer/appointments/${id}/payments`, { method: 'card', card_token: card }, idemKey);

    const refused = await pay(REFUSED_CARD);
    if (codeOf(refused) === 'payments.fee_config_missing') throw new Error('Faltam as taxas da Koovela no back-office, aprovadas por duas pessoas (payments.fee_config_missing).');
    if (codeOf(refused) === 'payments.card_attempts_limited') throw new Error('Limite de 5 cartões recusados por hora atingido por este telefone ou endereço (REQ-PAG-025); rode de novo em uma hora.');
    if (codeOf(refused) === 'payments.psp_unavailable') throw new SmokeSkip('provedor de pagamento indisponível neste ambiente');
    if (expectStatus(refused, 'pagar com cartão recusado', 200, 201).state !== 'failed') throw new Error(`Cartão recusado deveria dar failed, deu ${String(obj(refused.data).state)}`);

    const idemKey = `smoke-pay-${randomUUID()}`;
    const paid = expectStatus(await pay(APPROVED_CARD, idemKey), 'pagar o sinal', 200, 201);
    const again = expectStatus(await pay(APPROVED_CARD, idemKey), 'repetir o pagamento', 200, 201);
    if (paid.payment_id !== again.payment_id) throw new Error('A repetição com a mesma chave criou outro pagamento.');
    const amount = Number(obj(paid.amount).amount_cents ?? paid.amount_cents);
    if (amount !== DEPOSIT_CENTS) throw new Error(`Esperava sinal de ${DEPOSIT_CENTS} centavos, cobrou ${amount}`);

    const confirmed = await poll(30, 1000, async () => {
      const mine = expectStatus(await consumer('/v1/consumer/appointments?scope=upcoming'), 'listar agendamentos', 200);
      return list(mine.items).find((a) => a.appointment_id === id && a.state === 'CONFIRMADO');
    });
    if (!confirmed) throw new Error('O pagamento aprovado não confirmou o agendamento em 30 s.');
    await cancel(id);
    return `sinal de ${DEPOSIT_CENTS} de ${PRICE_CENTS} centavos: cartão recusado, aprovado, repetição sem cobrança dupla, agendamento confirmado (provedor simulado)`;
  });

  // Por último: a espera passa do prazo da autenticação recente que os outros passos precisam.
  await step('010', 'no-show', async () => {
    requireFlag('scheduling.policy');
    if (!ctx.withNoShow) throw new SmokeSkip('a falta só pode ser registrada depois da tolerância; use --with-no-show para esperar cerca de 10 minutos');
    await putPolicy({ free_cancel_hours: 0, late_cancel_fee_pct: 0, no_show_fee_pct: 100 }); // sem o sinal que o passo da 012 exige
    const slot = 5 * 60_000;
    const start = new Date(Math.ceil((ctx.now().getTime() + 30_000) / slot) * slot);
    const created = expectStatus(
      await staff('/v1/tenant/appointments', {
        branch_id: ctx.branchId,
        item_kind: 'service',
        item_id: ctx.serviceId,
        professional_id: ctx.professionalId,
        start: start.toISOString(),
        new_consumer: { name: 'Consumidor Smoke', phone: '+5511999990002' },
        override: { reason: 'Validacao da falta' },
      }),
      'agendamento manual',
      201,
    );
    await sleep(start.getTime() + GRACE_MINUTES * 60_000 + 5_000 - ctx.now().getTime());
    const marked = expectStatus(await staff(`/v1/tenant/appointments/${String(created.appointment_id)}/no-show`, {}), 'marcar falta', 200);
    if (marked.state !== 'NO_SHOW') throw new Error(`Esperava NO_SHOW, recebeu ${String(marked.state)}`);
    return `falta registrada em ${String(created.appointment_id)}`;
  });
}
