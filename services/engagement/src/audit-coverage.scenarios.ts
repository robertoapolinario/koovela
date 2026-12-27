import type { Kysely } from 'kysely';
import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { completedEvent, appointment, startEngagementEnv } from './__tests__/engagement-env.ts';
import { CareConsentService } from './care-notes/consent/consent.ts';
import { applySchedulingEvent } from './events/scheduling.ts';
import { decideModeration } from './reviews/moderation/decide.ts';
import type { AdminCaller } from './reviews/moderation/audit.ts';
import { currentTerms, saveTerms } from './reviews/screening/terms.ts';
import { ReviewSubmission } from './reviews/submit/submit.ts';
import type { EngagementSpaces } from './tenant-db.ts';

/** Cenários de cobertura de auditoria do `engagement` (`pnpm audit:generate`; REQ-AUD-001 e 006). */
export interface EngagementAuditHarness extends AuditHarness {
  readonly spaces: EngagementSpaces;
  readonly tenantId: string;
}

const support = (): AdminCaller => ({ accountId: newId(), ip: '10.0.0.1', requestId: newId(), correlationId: newId() });
const everyone = () => true;

export const auditCoverage: AuditCoverage<EngagementAuditHarness> = {
  async setup() {
    const env = await startEngagementEnv();
    const spaces = env.openSpaces();
    const tenantId = await env.provision();
    return {
      spaces,
      tenantId,
      auditRecords: async () =>
        [
          ...(await readAuditOutbox(spaces.global as unknown as Kysely<unknown>, 'engagement')),
          ...(await readAuditOutbox(spaces.tenant(tenantId) as unknown as Kysely<unknown>, 'engagement')),
        ].sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)),
      stop: () => env.stop(),
    };
  },
  scenarios: {
    async 'admin.review.moderate'(h) {
      const a = appointment(h.tenantId);
      await applySchedulingEvent(h.spaces, completedEvent(a, new Date()));
      const reviews = new ReviewSubmission({
        spaces: h.spaces,
        enabled: async () => everyone,
        ports: () => ({ consumer: async () => ({ name: 'Ana Souza', pre_registered: false }), businesses: async () => [{ business_id: a.businessId, health_restrictions: false }] }),
      });
      const held = await reviews.submit(a.consumerId, a.appointmentId, { rating: 1, tags: [], comment: 'Meu CPF é 529.982.247-25', show_first_name: true }, newId());
      await decideModeration({ spaces: h.spaces, enabled: everyone }, support(), { reviewId: held.review_id, decision: 'remove', reason: 'Tem dado pessoal.' }, new Date());
    },
    async 'admin.review.terms.update'(h) {
      const { version, ...terms } = await currentTerms(h.spaces.global);
      await saveTerms(h.spaces.global, support(), version, { ...terms, spike_min: 7 }, new Date());
    },
    async 'care.settings.manage'(h) {
      const businessId = newId();
      const care = new CareConsentService({
        spaces: h.spaces,
        enabled: async () => everyone,
        ports: () => ({
          consumer: async () => null,
          businesses: async () => [{ business_id: businessId, name: 'Clínica Luz', health_restrictions: true }],
          businessDocument: async () => ({
            business_id: businessId,
            name: 'Clínica Luz',
            person_type: 'company',
            document_formatted: 'CNPJ 11.222.333/0001-81',
            has_document: true,
          }),
        }),
      });
      await care.setSettings(
        { accountId: newId(), tenantId: h.tenantId, roles: ['owner'], branchScope: null },
        { businessId, notesEnabled: true },
        { ip: '10.0.0.1', requestId: newId(), correlationId: newId() },
      );
    },
  },
};
