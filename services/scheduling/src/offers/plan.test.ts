import { newId } from '@koovela/platform-outbox';
import { describe, expect, it } from 'vitest';
import { offerDeadline, planRound, type FreeSlot, type RoundCandidate } from './plan.ts';
import { quietUntil } from './quiet-hours.ts';

const TZ = 'America/Sao_Paulo';
const NOW = new Date('2026-08-03T13:00:00.000Z'); // segunda, 10h
const ANA = newId();
const slot = (iso: string, minutes = 30, professionalId = ANA): FreeSlot => ({ professionalId, start: new Date(iso), end: new Date(Date.parse(iso) + minutes * 60_000) });
const person = (slots: readonly FreeSlot[], over: Partial<RoundCandidate> = {}): RoundCandidate => ({
  entryId: newId(), consumerId: newId(), professionalId: null, periodFrom: '2026-08-01', periodTo: '2026-08-08', dayWindow: null, slots, refuses: () => false, ...over,
});
const plan = (candidates: readonly RoundCandidate[], over: Partial<Parameters<typeof planRound>[0]> = {}) => planRound({ now: NOW, timeZone: TZ, quietEnd: null, live: [], candidates, ...over });

describe('rodada de ofertas (T018; REQ-FIL-012)', () => {
  it('vai para as três primeiras pessoas da fila, na ordem', () => {
    const queue = Array.from({ length: 5 }, () => person([slot('2026-08-03T17:00:00Z')]));
    expect(plan(queue).offers.map((o) => o.entryId)).toEqual(queue.slice(0, 3).map((c) => c.entryId));
  });

  it('dá até três horários num aviso só, e no máximo três pessoas disputam cada horário', () => {
    const starts = ['17:00', '17:30', '18:00', '18:30'].map((h) => slot(`2026-08-03T${h}:00Z`));
    const queue = Array.from({ length: 7 }, () => person(starts));
    const { offers } = plan(queue);
    expect(offers.slice(0, 3).every((o) => o.options.length === 3)).toBe(true);
    // O quarto horário fica para as três pessoas seguintes; a sétima espera.
    expect(offers.slice(3).map((o) => o.options.map((s) => s.start.toISOString()))).toEqual(Array(3).fill(['2026-08-03T18:30:00.000Z']));
  });

  it('horário com oferta no prazo espera a rodada em curso; o de outro profissional segue', () => {
    const other = slot('2026-08-03T17:00:00Z', 30, newId());
    const { offers } = plan([person([slot('2026-08-03T17:15:00Z'), other])], { live: [slot('2026-08-03T17:00:00Z')] });
    expect(offers[0]?.options).toEqual([other]);
  });

  it('a mesma pessoa, com duas entradas, recebe um aviso por rodada', () => {
    const consumerId = newId();
    const free = [slot('2026-08-03T17:00:00Z')];
    expect(plan([person(free, { consumerId }), person(free, { consumerId })]).offers).toHaveLength(1);
  });

  it('não oferece o que a pessoa já recusou, nem fora do que ela pediu', () => {
    const free = [slot('2026-08-03T17:00:00Z')];
    expect(plan([person(free, { refuses: () => true }), person(free, { professionalId: newId() }), person(free, { dayWindow: { from: '08:00', to: '11:59' } })]).offers).toEqual([]);
  });

  it('no silêncio, a vaga em menos de 3 h sai na hora e a de 3 h ou mais espera (D60)', () => {
    const now = new Date('2026-08-04T10:00:00Z'); // 7h
    const quietEnd = quietUntil(now, TZ);
    const near = slot('2026-08-04T12:59:00Z');
    const far = slot('2026-08-04T13:30:00Z');
    const r = plan([person([near, far])], { now, quietEnd });
    expect(r.offers[0]?.options).toEqual([near]);
    expect(r.waitsForQuietEnd).toBe(true);
    expect(plan([person([slot('2026-08-04T13:00:00Z')])], { now, quietEnd }).offers).toEqual([]);
  });
});

describe('prazo para aceitar (REQ-FIL-012)', () => {
  it.each([
    ['2026-08-03T17:00:00Z', '2026-08-03T13:15:00.000Z'],
    ['2026-08-03T15:00:00Z', '2026-08-03T13:15:00.000Z'],
    ['2026-08-03T14:59:00Z', '2026-08-03T13:05:00.000Z'],
    ['2026-08-03T13:03:00Z', '2026-08-03T13:03:00.000Z'],
  ])('começa às %s: aceita até %s', (start, until) => expect(offerDeadline(new Date(start), NOW).toISOString()).toBe(until));
});

describe('horário de silêncio (21h às 8h da filial)', () => {
  it.each([
    ['2026-08-03T23:59:00Z', null],
    ['2026-08-04T00:00:00Z', '2026-08-04T11:00:00.000Z'],
    ['2026-08-04T10:59:00Z', '2026-08-04T11:00:00.000Z'],
    ['2026-08-04T11:00:00Z', null],
  ])('%s → %s', (now, end) => expect(quietUntil(new Date(now), TZ)?.toISOString() ?? null).toBe(end));
});
