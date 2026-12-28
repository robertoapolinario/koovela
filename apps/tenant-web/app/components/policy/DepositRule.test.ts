import { describe, expect, it } from 'vitest';
import { depositFrom, depositInput, type DepositBase } from './DepositRule.tsx';

/** Sinal na P19 (REQ-POL-003 e REQ-POL-004). */
const [A, B, OLD] = ['0190f0a1-0000-7000-8000-0000000000a1', '0190f0a1-0000-7000-8000-0000000000a2', '0190f0a1-0000-7000-8000-0000000000a3'];
const services = [{ service_id: A, name: 'Corte' }, { service_id: B, name: 'Barba' }];
const base = (modes: DepositBase['service_deposit_modes'], over: Partial<DepositBase> = {}): DepositBase => ({ deposit_kind: 'percent', deposit_value: 20, deposit_payment_minutes: 15, service_deposit_modes: modes, ...over });

describe('sinal por serviço', () => {
  it('reconhece "sempre", "nunca" e a escolha por serviço na versão vigente', () => {
    expect(depositFrom(null, services)).toMatchObject({ when: 'none', value: '', minutes: '10' });
    expect(depositFrom(base([{ service_id: A, mode: 'all' }, { service_id: B, mode: 'all' }]), services)).toMatchObject({ when: 'all', value: '20' });
    expect(depositFrom(base([{ service_id: A, mode: 'all' }]), services)).toMatchObject({ when: 'each', modes: { [A]: 'all', [B]: 'none' } });
    expect(depositFrom(base([], { deposit_kind: 'fixed', deposit_value: 3_050 }), services).value).toBe('30,50');
  });

  it('mantém a escolha de um serviço inativo e o valor já salvo quando nenhum serviço exige sinal', () => {
    const b = base([{ service_id: OLD, mode: 'all' }]);
    expect(depositInput(depositFrom(b, services), b)).toEqual({
      deposit: { kind: 'percent', value: 20, payment_minutes: 15 },
      service_deposit_modes: [{ service_id: OLD, mode: 'all' }, { service_id: A, mode: 'none' }, { service_id: B, mode: 'none' }],
    });
  });

  it.each([
    ['percentual abaixo de 10', { value: '9' }],
    ['percentual acima de 100', { value: '101' }],
    ['sem valor', { value: '' }],
    ['prazo abaixo de 5', { minutes: '4' }],
    ['prazo acima de 30', { minutes: '31' }],
    ['valor fixo zerado', { kind: 'fixed' as const, value: '0,00' }],
  ])('recusa %s', (_, patch) => {
    const form = depositFrom(base([{ service_id: A, mode: 'all' }]), services);
    expect(depositInput({ ...form, ...patch }, null)).toBeUndefined();
  });

  it('valor fixo vai em centavos', () => {
    const form = depositFrom(base([{ service_id: A, mode: 'all' }]), services);
    expect(depositInput({ ...form, kind: 'fixed', value: 'R$ 30,50' }, null)?.deposit).toEqual({ kind: 'fixed', value: 3_050, payment_minutes: 15 });
  });
});
