// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { configureSdk } from '@koovela/sdk';
import type { ManualRefundResponse } from '@koovela/sdk/payments';
import { withFlag } from '@koovela/testing/with-flag';
import FinancePage from '../../routes/finance.tsx';
import { parseBrlToCents, RefundAction } from './RefundAction.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { describe?: typeof describe }).describe ??= describe;

const PAYMENT_ID = 'pmt_000001_0000001_0000001';
const REFUND_ID = 'ref_000001_0000001_0000001';

let root: Root | undefined;
let host: HTMLElement | undefined;

function mount(node: ReactNode): HTMLElement {
  host = document.createElement('main');
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(node));
  return host;
}

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function setFieldValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function submitForm(form: HTMLFormElement): void {
  act(() => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': status >= 400 ? 'application/problem+json' : 'application/json',
    },
  });
}

beforeEach(() => {
  configureSdk({ baseUrl: 'https://api.koovela.test' });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

withFlag('payments.enabled', [true, false], (enabled, flags) => {
  it(
    enabled
      ? 'P21 exibe RefundAction quando payments.enabled está ligada'
      : 'P21 exibe aviso de funcionalidade desabilitada quando payments.enabled está desligada',
    async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/v1/flags')) return jsonResponse({ flags });
        if (url.includes('/v1/tenant/support-sessions/active')) return jsonResponse({ session: null });
        return jsonResponse({}, 404);
      });
      vi.stubGlobal('fetch', fetchMock);

      const el = mount(<FinancePage />);
      expect(el.querySelector('[data-screen-code="P21"]')).not.toBeNull();
      await flushMicrotasks();

      const action = el.querySelector('[data-testid="refund-action"]');
      if (enabled) {
        expect(action).not.toBeNull();
        expect(el.textContent).not.toContain('temporariamente desabilitados');
      } else {
        expect(action).toBeNull();
        expect(el.textContent).toContain('Pagamentos online e estornos estão temporariamente desabilitados.');
      }
    },
  );
});

describe('P21 & RefundAction (spec 012 US6, T046)', () => {
  it('P21 bloqueia RefundAction quando getActiveSupportSession retorna sessão ativa', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/flags')) return jsonResponse({ flags: { 'payments.enabled': true } });
      if (url.includes('/v1/tenant/support-sessions/active')) {
        return jsonResponse({
          session: {
            support_session_id: '01900000-0000-7000-8000-000000000099',
            expires_at: '2099-01-01T00:00:00.000Z',
          },
        });
      }
      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const el = mount(<FinancePage />);
    await flushMicrotasks();

    expect(el.textContent).toContain('Estorno manual bloqueado durante sessão de suporte.');
    const submitBtn = el.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    expect(submitBtn?.disabled).toBe(true);
  });

  it('bloqueia submissão quando isSupportSession=true ou canRefund=false', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const elSupport = mount(
      <RefundAction paymentId={PAYMENT_ID} refundableCents={5000n} isSupportSession={true} />,
    );
    expect(elSupport.textContent).toContain('Estorno manual bloqueado durante sessão de suporte.');
    expect((elSupport.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    submitForm(elSupport.querySelector('form') as HTMLFormElement);
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();

    act(() => root?.unmount());
    host?.remove();

    const elForbidden = mount(
      <RefundAction paymentId={PAYMENT_ID} refundableCents={5000n} canRefund={false} />,
    );
    expect(elForbidden.textContent).toContain('Você não tem permissão para registrar estornos manuais.');
    expect((elForbidden.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
    submitForm(elForbidden.querySelector('form') as HTMLFormElement);
    await flushMicrotasks();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('valida valor em BRL (> 0 e <= refundableCents) e tamanho do motivo no cliente antes de chamar a API', async () => {
    expect(parseBrlToCents('125,50')).toBe(12550n);
    expect(parseBrlToCents('1.234,56')).toBe(123456n);
    expect(parseBrlToCents('R$ 50')).toBe(5000n);
    expect(parseBrlToCents('abc')).toBeNull();

    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const el = mount(<RefundAction paymentId={PAYMENT_ID} refundableCents={5000n} />);
    const form = el.querySelector('form') as HTMLFormElement;
    const amountInput = el.querySelector('input[name="amount_brl"]') as HTMLInputElement;
    const reasonInput = el.querySelector('textarea[name="reason"]') as HTMLTextAreaElement;

    // Zero / invalid amount + short reason
    setFieldValue(amountInput, '0,00');
    setFieldValue(reasonInput, 'curt');
    submitForm(form);
    await flushMicrotasks();

    expect(el.textContent).toContain('Informe um valor em reais maior que zero.');
    expect(el.textContent).toContain('Informe um motivo entre 5 e 500 caracteres.');
    expect(fetchMock).not.toHaveBeenCalled();

    // Exceeds refundableCents (5000n)
    setFieldValue(amountInput, '50,01');
    setFieldValue(reasonInput, 'Motivo válido com mais de cinco letras');
    submitForm(form);
    await flushMicrotasks();

    expect(el.textContent).toContain('O valor informado excede o saldo disponível para estorno.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('executa step-up MFA após 403 identity.step_up_required preservando Idempotency-Key, sem tenant_id no body, e exibe payout_debt_created', async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    let stepUpCompleted = false;

    const responsePayload: ManualRefundResponse = {
      refund_id: REFUND_ID,
      payment_id: PAYMENT_ID,
      state: 'settled',
      amount: { amount_cents: 4500, currency: 'BRL' },
      reason: 'Estorno combinado com o cliente',
      psp_refund_ref: 'fake_ref_123',
      reversed_parts: [
        {
          party: 'business',
          payee_id: 'pay_biz001_0000001_0000001',
          amount_cents: 3000,
          status: 'settled',
        },
        {
          party: 'professional',
          payee_id: null,
          amount_cents: 1500,
          status: 'pending_professional',
        },
      ],
      payout_debt_created: true,
      already_refunded: false,
    };

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const rawHeaders = (init?.headers ?? {}) as Record<string, string>;
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        headers[k.toLowerCase()] = String(v);
      }
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, headers, body });

      if (url.endsWith(`/v1/tenant/payments/${PAYMENT_ID}/refunds`)) {
        if (!stepUpCompleted) {
          return jsonResponse(
            {
              type: 'https://api.koovela.com/problems/step-up-required',
              title: 'Confirme que é você',
              status: 403,
              code: 'identity.step_up_required',
              request_id: '01900000-0000-7000-8000-000000000040',
            },
            403,
          );
        }
        return jsonResponse(responsePayload, 201);
      }

      if (url.endsWith('/v1/auth/step-up')) {
        stepUpCompleted = true;
        return jsonResponse({
          session_id: '01900000-0000-7000-8000-000000000011',
          kind: 'staff',
          expires_in: 300,
          access_expires_at: '2026-12-17T12:05:00.000Z',
        });
      }

      return jsonResponse({}, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const onRefunded = vi.fn();
    const el = mount(
      <RefundAction paymentId={PAYMENT_ID} refundableCents={5000n} onRefunded={onRefunded} />,
    );

    const form = el.querySelector('form') as HTMLFormElement;
    setFieldValue(el.querySelector('input[name="amount_brl"]') as HTMLInputElement, '45,00');
    setFieldValue(
      el.querySelector('textarea[name="reason"]') as HTMLTextAreaElement,
      'Estorno combinado com o cliente',
    );

    submitForm(form);
    await flushMicrotasks();

    // First attempt hit 403 identity.step_up_required -> shows OTP field
    expect(el.querySelector('[data-testid="refund-step-up"]')).not.toBeNull();
    const otpInput = el.querySelector('[data-testid="otp"]') as HTMLInputElement;
    expect(otpInput).not.toBeNull();

    setFieldValue(otpInput, '654321');
    submitForm(form);
    await flushMicrotasks();

    // Step-up + retry succeeded
    const refundCalls = calls.filter((c) => c.url.endsWith(`/v1/tenant/payments/${PAYMENT_ID}/refunds`));
    const stepUpCalls = calls.filter((c) => c.url.endsWith('/v1/auth/step-up'));

    expect(stepUpCalls).toHaveLength(1);
    expect(stepUpCalls[0]!.body).toEqual({ method: 'totp', code: '654321' });

    expect(refundCalls).toHaveLength(2);
    expect(refundCalls[0]!.headers['idempotency-key']).toBeTruthy();
    expect(refundCalls[1]!.headers['idempotency-key']).toBe(refundCalls[0]!.headers['idempotency-key']);
    expect(refundCalls[1]!.body).toEqual({
      amount: { amount_cents: 4500, currency: 'BRL' },
      reason: 'Estorno combinado com o cliente',
    });
    expect(refundCalls[1]!.body).not.toHaveProperty('tenant_id');

    expect(onRefunded).toHaveBeenCalledWith(responsePayload);
    const resultEl = el.querySelector('[data-testid="refund-result"]');
    expect(resultEl).not.toBeNull();
    expect(resultEl?.textContent).toContain(REFUND_ID);
    expect(resultEl?.textContent).toContain('débito de repasse');
    expect(resultEl?.textContent).toContain('pending_professional');
  });
});
