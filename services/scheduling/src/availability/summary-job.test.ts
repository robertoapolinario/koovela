import { describe, expect, it } from 'vitest';
import { domainModule } from '../index.ts';

describe('agendamento de manutenção e resumo (spec 008, T055/T059)', () => {
  it('T059: domainModule.jobs agenda availability-summary a cada 15 minutos', () => {
    const job = (domainModule.jobs ?? []).find((j) => j.name === 'availability-summary');
    expect(job).toBeDefined();
    expect(job!.everyMs).toBe(900_000);
  });

  it('T055: job de partições com DDL NÃO roda no worker do serviço (fica no migrador)', () => {
    const ddlJobs = (domainModule.jobs ?? []).filter((j) => j.name.toLowerCase().includes('partition'));
    expect(ddlJobs).toEqual([]);
  });
});
