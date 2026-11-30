import { AppError } from '@koovela/platform-errors';
import type { BranchState, BusinessState } from '../db.ts';

/**
 * Máquinas de estado do negócio e da filial (spec 005, T017; data-model.md §4):
 *   - negócio: `draft` → `published` (exige prontidão) · `published` ↔ `unpublished`;
 *     encerrar a última filial ativa → `unpublished`;
 *   - filial: `draft` → `active` ↔ `paused` · `active`/`paused` → `closed` (sem agendamentos futuros;
 *     o link da filial passa a levar à página do negócio). `closed` não volta.
 */
export const BUSINESS_TRANSITIONS: Readonly<Record<BusinessState, readonly BusinessState[]>> = {
  draft: ['published'],
  published: ['unpublished'],
  unpublished: ['published'],
};

export const BRANCH_TRANSITIONS: Readonly<Record<BranchState, readonly BranchState[]>> = {
  draft: ['active'],
  active: ['paused', 'closed'],
  paused: ['active', 'closed'],
  closed: [],
};

export function assertBusinessTransition(from: BusinessState, to: BusinessState): void {
  if (!BUSINESS_TRANSITIONS[from].includes(to)) throw new AppError('tenancy.invalid_transition', 409, { vars: { from, to } });
}

export function assertBranchTransition(from: BranchState, to: BranchState): void {
  if (!BRANCH_TRANSITIONS[from].includes(to)) throw new AppError('tenancy.invalid_transition', 409, { vars: { from, to } });
}
