import { describe, expect, it } from 'vitest';
import { checkRbacActions } from '../src/rbac-actions.ts';

// T040 — operação sem x-koovela-action, ou com ação fora da matriz, falha o contracts:check.
const matrix = 'version: 1\nroles: [owner]\nactions:\n  team.invite: { scope: network, cells: { owner: allow } }\n';
const api = (op: string) => `openapi: 3.1.0\npaths:\n  /v1/x:\n    post:\n      operationId: x\n${op}      responses: {}\n`;

describe('rbac-actions', () => {
  it('operação com ação da matriz passa', () => {
    expect(checkRbacActions(new Map([['a.yaml', api('      x-koovela-action: team.invite\n')]]), matrix)).toEqual([]);
  });
  it('operação sem ação falha', () => {
    expect(checkRbacActions(new Map([['a.yaml', api('')]]), matrix)).toEqual([{ file: 'a.yaml', operation: 'x', problem: 'missing_action' }]);
  });
  it('ação fora da matriz falha', () => {
    expect(checkRbacActions(new Map([['a.yaml', api('      x-koovela-action: team.nope\n')]]), matrix)).toEqual([{ file: 'a.yaml', operation: 'x', problem: 'unknown_action', action: 'team.nope' }]);
  });
});
