import { describe, expect, it } from 'vitest';
import { matrix } from '@koovela/platform-authz';

/**
 * T025 (spec 020 US4, REQ-ANO-034, SC-002):
 * Confere cada célula por papel na matriz gerada, garantindo que Suporte (inclusive em sessão)
 * e SRE sejam sempre negados em anotações e alertas de cuidado.
 */
describe('matriz RBAC de care-notes por papel (T025)', () => {
  it('care_note.read: suporte, SRE e recepção sempre negados; gerente só com manager.care_note.read', () => {
    const cells = matrix.actions['care_note.read']?.cells as Record<string, unknown>;
    expect(cells).toBeDefined();
    expect(cells.support).toBe('deny');
    expect(cells.sre).toBe('deny');
    expect(cells.receptionist).toBe('deny');
    expect(cells.owner).toBe('allow');
    expect(cells.professional).toBe('allow_scoped');
    expect(cells.consumer).toBe('allow_scoped');
    expect(cells.manager).toEqual({ allow_if_granted: 'manager.care_note.read' });
  });

  it('care_note.write: apenas profissional (scoped) e proprietário', () => {
    const cells = matrix.actions['care_note.write']?.cells as Record<string, unknown>;
    expect(cells.support).toBe('deny');
    expect(cells.sre).toBe('deny');
    expect(cells.receptionist).toBe('deny');
    expect(cells.manager).toBe('deny');
    expect(cells.owner).toBe('allow');
    expect(cells.professional).toBe('allow_scoped');
  });

  it('care_alert.read_content: suporte, SRE e recepção sempre negados; gerente só com grant', () => {
    const cells = matrix.actions['care_alert.read_content']?.cells as Record<string, unknown>;
    expect(cells.support).toBe('deny');
    expect(cells.sre).toBe('deny');
    expect(cells.receptionist).toBe('deny');
    expect(cells.owner).toBe('allow');
    expect(cells.professional).toBe('allow_scoped');
    expect(cells.manager).toEqual({ allow_if_granted: 'manager.care_note.read' });
  });

  it('care_alert.read: recepção pode consultar apenas has_active_alert; suporte e SRE sempre negados', () => {
    const cells = matrix.actions['care_alert.read']?.cells as Record<string, unknown>;
    expect(cells.support).toBe('deny');
    expect(cells.sre).toBe('deny');
    expect(cells.receptionist).toBe('allow_scoped');
    expect(cells.owner).toBe('allow');
    expect(cells.professional).toBe('allow_scoped');
  });

  it('care_alert.write: apenas profissional (scoped) e proprietário', () => {
    const cells = matrix.actions['care_alert.write']?.cells as Record<string, unknown>;
    expect(cells.support).toBe('deny');
    expect(cells.sre).toBe('deny');
    expect(cells.receptionist).toBe('deny');
    expect(cells.manager).toBe('deny');
    expect(cells.owner).toBe('allow');
    expect(cells.professional).toBe('allow_scoped');
  });
});
