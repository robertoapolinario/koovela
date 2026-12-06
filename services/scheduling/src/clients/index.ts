import { httpCatalogClient, type CatalogPort } from './catalog.ts';
import { httpTenancyClient, type TenancyPort } from './tenancy.ts';
import { httpWorkforceClient, type WorkforcePort } from './workforce.ts';
import { defaultSubjectDurationPort, type SubjectDurationPort } from '../availability/subject-duration.ts';

export type { CatalogPort, ComboPlanStep, ResolvedComboPlan, ResolvedServiceVersion } from './catalog.ts';
export type { BranchSummaryView, BusinessSummaryView, OpeningHoursView, TenancyPort, TenantStatusView } from './tenancy.ts';
export type { EligibleProfessionalDto, TimeOffConflictDto, WorkIntervalDto, WorkIntervalsResponse, WorkforcePort } from './workforce.ts';
export type { SubjectDurationPort, SubjectDurationResolution } from '../availability/subject-duration.ts';

export interface SchedulingPorts {
  readonly tenancy: TenancyPort;
  readonly catalog: CatalogPort;
  readonly workforce: WorkforcePort;
  readonly subjectDuration: SubjectDurationPort;
}

export function defaultPorts(opts: {
  readonly coreBaseUrl?: string | undefined;
  readonly tenancyToken?: () => string | undefined;
  readonly catalogToken?: () => string | undefined;
  readonly workforceToken?: () => string | undefined;
}): SchedulingPorts {
  const baseUrl = opts.coreBaseUrl ?? 'http://127.0.0.1:8080';
  return {
    tenancy: httpTenancyClient({ baseUrl, token: opts.tenancyToken ?? (() => undefined) }),
    catalog: httpCatalogClient({ baseUrl, token: opts.catalogToken ?? (() => undefined) }),
    workforce: httpWorkforceClient({ baseUrl, token: opts.workforceToken ?? (() => undefined) }),
    subjectDuration: defaultSubjectDurationPort(),
  };
}
