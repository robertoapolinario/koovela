// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureSdk } from '@koovela/sdk';
import ProAgendaPaymentPage from './agenda-payment.tsx';
import FinancePage from '../finance.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const APPT_ID = '01950000-0000-7000-8000-000000000099';
const PAYMENT_ID = 'pay_000001_0000001_0000001';
const REQUEST_ID = 'req_000001_0000001_0000001';

let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(node: ReactNode): HTMLElement {
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function setInputValue(el: HTMLInputElement | HTMLSelectElement, value: string): void {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
}

beforeEach(() => {
  configureSdk({ baseUrl: 'https://api.koovela.test' });
  window.history.replaceState({}, '', `/pro/agenda/payment?appointment_id=${APPT_ID}`);
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  window.history.replaceState({}, '', '/');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('KD8 — integração SDK (T038/T080)', () => {
  it('registra pagamento no local com Idempotency-Key e centavos inteiros, e anula o pagamento', async () => {
    const calls: { url: string; method: string; body?: string; idem?: string | null }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        const headers = new Headers(init?.headers);
        calls.push({
          url,
          method,
          ...(typeof init?.body === 'string' ? { body: init.body } : {}),
          idem: headers.get('idempotency-key'),
        });
        if (url.endsWith(`/v1/tenant/appointments/${APPT_ID}/on-site-payments`) && method === 'POST') {
          return jsonResponse(
            {
              payment_id: PAYMENT_ID,
              appointment_id: APPT_ID,
              state: 'approved',
              method: 'on_site_pix',
              amount: { amount_cents: 12550, currency: 'BRL' },
              origin: 'off_platform',
            },
            201,
          );
        }
        if (url.endsWith(`/v1/tenant/payments/${PAYMENT_ID}/void`) && method === 'POST') {
          return jsonResponse({
            payment_id: PAYMENT_ID,
            voided_at: '2026-12-20T12:00:00.000Z',
            voided_by: 'staff-1',
          });
        }
        return jsonResponse({}, 404);
      }),
    );

    const el = mount(<ProAgendaPaymentPage />);
    await flush();

    const pixChip = [...el.querySelectorAll('button')].find((b) => b.textContent === 'Pix direto');
    expect(pixChip).toBeTruthy();
    act(() => pixChip?.click());

    const amountInput = el.querySelector('input[name="amount_brl"]') as HTMLInputElement;
    setInputValue(amountInput, '125,50');

    const recordBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Registrar pagamento no local'),
    );
    act(() => recordBtn?.click());
    await flush();

    expect(calls[0]?.url).toContain(`/v1/tenant/appointments/${APPT_ID}/on-site-payments`);
    expect(calls[0]?.idem).toBeTruthy();
    expect(JSON.parse(calls[0]?.body ?? '{}')).toEqual({
      method: 'on_site_pix',
      amount: { amount_cents: 12550, currency: 'BRL' },
    });
    expect(el.querySelector('[data-testid="kd8-status"]')?.textContent).toContain('125,50');

    const voidBtn = el.querySelector('[data-testid="kd8-void-btn"]') as HTMLButtonElement;
    expect(voidBtn).toBeTruthy();
    act(() => voidBtn.click());
    await flush();

    expect(calls[1]?.url).toContain(`/v1/tenant/payments/${PAYMENT_ID}/void`);
    expect(el.querySelector('[data-testid="kd8-status"]')?.textContent).toContain(PAYMENT_ID);
    expect(el.querySelector('[data-testid="kd8-void-btn"]')).toBeNull();
  });

  it('envia pedido de pagamento do restante e exibe o pay_path retornado pelo SDK', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/v1/tenant/payment-requests') && init?.method === 'POST') {
        expect(JSON.parse(String(init.body))).toEqual({
          appointment_id: APPT_ID,
          kind: 'difference',
          amount: { amount_cents: 4500, currency: 'BRL' },
        });
        return jsonResponse(
          {
            request_id: REQUEST_ID,
            appointment_id: APPT_ID,
            kind: 'difference',
            state: 'pending',
            amount: { amount_cents: 4500, currency: 'BRL' },
            pay_path: `/pagamento-pedido/${REQUEST_ID}`,
          },
          201,
        );
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const el = mount(<ProAgendaPaymentPage />);
    await flush();

    const kindSelect = el.querySelector('select') as HTMLSelectElement;
    setInputValue(kindSelect, 'difference');

    const amountInput = el.querySelector('input[name="amount_brl"]') as HTMLInputElement;
    setInputValue(amountInput, '45,00');

    const requestBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Cobrar restante pelo app'),
    );
    act(() => requestBtn?.click());
    await flush();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[data-testid="kd8-request-link"]')?.textContent).toContain(
      `/pagamento-pedido/${REQUEST_ID}`,
    );
  });

  it('exibe erro específico quando voidOnSitePayment responde 403 payments.void_owner_only', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith(`/v1/tenant/appointments/${APPT_ID}/on-site-payments`)) {
          return jsonResponse(
            {
              payment_id: PAYMENT_ID,
              appointment_id: APPT_ID,
              state: 'approved',
              method: 'on_site_cash',
              amount: { amount_cents: 10000, currency: 'BRL' },
              origin: 'off_platform',
            },
            201,
          );
        }
        return jsonResponse({ code: 'payments.void_owner_only', detail: 'Somente proprietário.' }, 403);
      }),
    );

    const el = mount(<ProAgendaPaymentPage />);
    await flush();

    const recordBtn = [...el.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Registrar pagamento no local'),
    );
    act(() => recordBtn?.click());
    await flush();

    const voidBtn = el.querySelector('[data-testid="kd8-void-btn"]') as HTMLButtonElement;
    act(() => voidBtn.click());
    await flush();

    expect(el.querySelector('[role="alert"]')?.textContent).toContain('Proprietário');
  });

  it('exibe seção de chargebacks na P21 carregada via listTenantChargebacks', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/v1/flags')) return jsonResponse({ flags: { 'payments.enabled': true } });
        if (url.includes('/v1/tenant/support-sessions/active')) return jsonResponse({ session: null });
        if (url.includes('/v1/tenant/businesses')) return jsonResponse({ items: [] });
        if (url.includes('/v1/tenant/finance/summary')) {
          return jsonResponse({
            from: '2026-12-01',
            to: '2026-12-31',
            totals: {
              received_cents: 0,
              to_receive_cents: 0,
              psp_fees_cents: 0,
              koovela_fees_cents: 0,
              refunds_cents: 0,
              chargebacks_cents: 8000,
              payments: 0,
            },
            by_method: [],
            by_branch: [],
            payments: [],
            truncated: false,
          });
        }
        if (url.includes('/v1/tenant/chargebacks')) {
          return jsonResponse({
            items: [
              {
                id: 'chb_1',
                payment_id: PAYMENT_ID,
                state: 'opened',
                amount_cents: 8000,
                psp_chargeback_ref: 'psp_cb_1',
                reason_code: 'fraud',
                due_at: '2026-12-30T12:00:00.000Z',
                evidence: null,
                created_at: '2026-12-20T12:00:00.000Z',
              },
            ],
          });
        }
        return jsonResponse({});
      }),
    );

    const el = mount(<FinancePage />);
    await flush();
    await flush();

    const section = el.querySelector('[data-testid="finance-chargebacks"]');
    expect(section?.textContent).toContain(PAYMENT_ID);
    expect(section?.textContent).toContain('fraud');
    expect(section?.textContent).toContain('Em aberto');
  });
});
