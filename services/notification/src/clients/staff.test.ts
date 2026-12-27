import { expect, it } from 'vitest';
import { httpStaff } from './staff.ts';

const TENANT = '01950000-0000-7000-8000-000000000001';
const BRANCH = '01950000-0000-7000-8000-000000000002';
const PRO = '01950000-0000-7000-8000-000000000003';
const PERSON = '01950000-0000-7000-8000-000000000004';
const audience = { tenantId: TENANT, branchId: BRANCH, professionalId: PRO };

function stub(answers: Record<string, { status: number; body?: unknown }>) {
  const calls: { path: string; auth: string | null; tenant: string | null; body: unknown }[] = [];
  const f = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    const headers = new Headers(init.headers);
    calls.push({ path, auth: headers.get('authorization'), tenant: headers.get('x-tenant-id'), body: init.body ? JSON.parse(String(init.body)) : undefined });
    const a = Object.entries(answers).find(([p]) => path.startsWith(p))?.[1] ?? { status: 500 };
    return new Response(JSON.stringify(a.body ?? {}), { status: a.status });
  }) as typeof fetch;
  return { calls, staff: httpStaff({ baseUrl: 'http://core', tokens: { identity: 'id', workforce: 'wf' }, fetch: f }) };
}
const WORKFORCE = '/v1/internal/workforce/professionals/';
const IDENTITY = '/v1/internal/identity/staff/contacts';

it('troca o colaborador pela pessoa e pede os contatos da filial', async () => {
  const { calls, staff } = stub({ [WORKFORCE]: { status: 200, body: { person_id: PERSON } }, [IDENTITY]: { status: 200, body: { items: [] } } });
  expect(await staff.recipients(audience)).toEqual([]);
  expect(calls).toEqual([
    { path: `${WORKFORCE}${PRO}`, auth: 'Bearer wf', tenant: TENANT, body: undefined },
    { path: IDENTITY, auth: 'Bearer id', tenant: null, body: { tenant_id: TENANT, branch_id: BRANCH, person_id: PERSON } },
  ]);
});

it('colaborador sem acesso ao app ou desconhecido: os outros são avisados', async () => {
  for (const answer of [{ status: 200, body: { person_id: null } }, { status: 404 }]) {
    const { calls, staff } = stub({ [WORKFORCE]: answer, [IDENTITY]: { status: 200, body: { items: [] } } });
    await staff.recipients(audience);
    expect(calls.at(-1)?.body).toMatchObject({ person_id: null });
  }
});

it('serviço fora do ar é erro, para o aviso ser tentado de novo', async () => {
  await expect(stub({ [WORKFORCE]: { status: 503 } }).staff.recipients(audience)).rejects.toThrow('workforce');
  await expect(stub({ [WORKFORCE]: { status: 404 }, [IDENTITY]: { status: 404 } }).staff.recipients(audience)).rejects.toThrow('identity');
});
