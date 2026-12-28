import { beforeEach, describe, expect, it, vi } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { canReadCareNote, clearAttendanceCache, type CareAccessCaller, type CareNoteAccessTarget } from './access.ts';

const NOW = new Date('2026-08-10T12:00:00.000Z');

function makeNote(overrides: Partial<CareNoteAccessTarget> = {}): CareNoteAccessTarget {
  return {
    noteId: newId(),
    businessId: newId(),
    holderConsumerId: newId(),
    authorAccountId: newId(),
    authorProfessionalId: newId(),
    ...overrides,
  };
}

function makeCaller(overrides: Partial<CareAccessCaller> = {}): CareAccessCaller {
  return {
    kind: 'staff',
    accountId: newId(),
    tenantId: newId(),
    roles: ['professional'],
    ...overrides,
  };
}

describe('canReadCareNote (T005, REQ-ANO-031..034)', () => {
  beforeEach(() => {
    clearAttendanceCache();
  });

  it('nega suporte (inclusive em sessão aberta), SRE e recepção', async () => {
    const note = makeNote();
    const deps = {
      hasActiveAttendance: vi.fn(async () => true),
      isFormerProfessional: vi.fn(async () => false),
      now: () => NOW,
    };

    expect(await canReadCareNote(makeCaller({ kind: 'support', roles: ['support'] }), note, deps)).toBe(false);
    expect(await canReadCareNote(makeCaller({ kind: 'platform_admin', roles: ['sre'] }), note, deps)).toBe(false);
    expect(await canReadCareNote(makeCaller({ kind: 'staff', roles: ['sre'] }), note, deps)).toBe(false);
    expect(await canReadCareNote(makeCaller({ kind: 'staff', roles: ['receptionist'] }), note, deps)).toBe(false);
    expect(deps.hasActiveAttendance).not.toHaveBeenCalled();
  });

  it('permite ao consumidor ler apenas as próprias anotações', async () => {
    const note = makeNote();
    const deps = {
      hasActiveAttendance: vi.fn(async () => false),
      isFormerProfessional: vi.fn(async () => false),
      now: () => NOW,
    };

    expect(await canReadCareNote(makeCaller({ kind: 'consumer', accountId: note.holderConsumerId, roles: ['consumer'] }), note, deps)).toBe(true);
    expect(await canReadCareNote(makeCaller({ kind: 'consumer', accountId: newId(), roles: ['consumer'] }), note, deps)).toBe(false);
  });

  it('gerente só lê com a liberação manager.care_note.read', async () => {
    const note = makeNote();
    const deps = {
      hasActiveAttendance: vi.fn(async () => false),
      isFormerProfessional: vi.fn(async () => false),
      now: () => NOW,
    };

    expect(await canReadCareNote(makeCaller({ roles: ['manager'], grants: [] }), note, deps)).toBe(false);
    expect(await canReadCareNote(makeCaller({ roles: ['manager'], grants: ['manager.care_note.read'] }), note, deps)).toBe(true);
  });

  it('vínculo encerrado nunca lê, mesmo sendo autor', async () => {
    const authorId = newId();
    const note = makeNote({ authorAccountId: authorId, authorProfessionalId: authorId });
    const deps = {
      hasActiveAttendance: vi.fn(async () => true),
      isFormerProfessional: vi.fn(async () => true),
      now: () => NOW,
    };

    expect(await canReadCareNote(makeCaller({ accountId: authorId, professionalId: authorId }), note, deps)).toBe(false);
  });

  it('profissional que atende o cliente lê (com cache de 5 min); quem não atende é negado', async () => {
    const note = makeNote();
    const proCaller = makeCaller();
    const hasActiveAttendance = vi.fn(async () => true);
    const deps = {
      hasActiveAttendance,
      isFormerProfessional: vi.fn(async () => false),
      now: () => NOW,
    };

    expect(await canReadCareNote(proCaller, note, deps)).toBe(true);
    expect(await canReadCareNote(proCaller, note, deps)).toBe(true);
    expect(hasActiveAttendance).toHaveBeenCalledTimes(1);

    clearAttendanceCache();
    const deniedDeps = {
      hasActiveAttendance: vi.fn(async () => false),
      isFormerProfessional: vi.fn(async () => false),
      now: () => NOW,
    };
    expect(await canReadCareNote(proCaller, note, deniedDeps)).toBe(false);
  });
});
