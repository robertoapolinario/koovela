import type { Kysely } from 'kysely';
import { readAuditOutbox, type AuditCoverage, type AuditHarness } from '@koovela/platform-audit';
import { newId } from '@koovela/platform-outbox';
import { uuidToBin } from '@koovela/platform-tenancy';
import { completedEvent, appointment, startEngagementEnv } from './__tests__/engagement-env.ts';
import { recordsCare } from './care-notes/access/records-care.ts';
import { CareAlertsService } from './care-notes/alerts/alerts.ts';
import { testCareAlertsKek } from './care-notes/alerts/crypto.ts';
import { CareConsentService } from './care-notes/consent/consent.ts';
import { testCareNotesKek } from './care-notes/crypto.ts';
import { CareNotesService } from './care-notes/notes/notes.ts';
import { exportConsumerBase } from './records/export/export.ts';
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
const meta = () => ({ ip: '10.0.0.1', requestId: newId(), correlationId: newId() });

async function seedCareFixture(h: EngagementAuditHarness) {
  const businessId = newId();
  const branchId = newId();
  const consumerId = newId();
  const proId = newId();
  const appointmentId = newId();
  const now = new Date();
  const ports = () => ({
    consumer: async () => ({ name: 'Ana Souza', pre_registered: false }),
    businesses: async () => [{ business_id: businessId, name: 'Clínica Luz', health_restrictions: true }],
    businessDocument: async () => ({
      business_id: businessId,
      name: 'Clínica Luz',
      person_type: 'company' as const,
      document_formatted: 'CNPJ 11.222.333/0001-81',
      has_document: true,
    }),
  });
  const consent = new CareConsentService({ spaces: h.spaces, enabled: async () => everyone, ports, now: () => now });
  await h.spaces.global
    .insertInto('engagement_care_business_tenant')
    .ignore()
    .values({ business_id: uuidToBin(businessId), tenant_id: uuidToBin(h.tenantId) })
    .execute();
  await h.spaces.global
    .insertInto('engagement_care_consumer_tenant')
    .values({ consumer_id: uuidToBin(consumerId), tenant_id: uuidToBin(h.tenantId), updated_at: now })
    .onDuplicateKeyUpdate({ updated_at: now })
    .execute();
  await consent.decideAsConsumer(consumerId, businessId, { decision: 'grant', textVersion: '1', channel: 'app' }, meta());
  await h.spaces
    .tenant(h.tenantId)
    .insertInto('engagement_appointment_ref')
    .values({
      appointment_id: uuidToBin(appointmentId),
      consumer_id: uuidToBin(consumerId),
      business_id: uuidToBin(businessId),
      branch_id: uuidToBin(branchId),
      item_id: uuidToBin(newId()),
      professional_id: uuidToBin(proId),
      start_at: now,
      timezone: 'America/Sao_Paulo',
      state: 'EM_ATENDIMENTO',
      completed_at: null,
      last_event_at: now,
      origin: 'direct',
    })
    .execute();
  const notes = new CareNotesService({ spaces: h.spaces, consent, enabled: async () => everyone, ports, kek: testCareNotesKek, now: () => now });
  const alerts = new CareAlertsService({ spaces: h.spaces, consent, enabled: async () => everyone, ports, kek: testCareAlertsKek, now: () => now });
  return { businessId, consumerId, proId, appointmentId, notes, alerts };
}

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
    async 'care_alert.read'(h) {
      const f = await seedCareFixture(h);
      await f.alerts.listAlerts(
        { accountId: newId(), tenantId: h.tenantId, roles: ['receptionist'], branchScope: null },
        f.consumerId,
        f.businessId,
        meta(),
      );
    },
    async 'care_alert.write'(h) {
      const f = await seedCareFixture(h);
      await f.alerts.createAlert(
        { accountId: f.proId, tenantId: h.tenantId, roles: ['professional'], branchScope: null, professionalId: f.proId },
        f.consumerId,
        { businessId: f.businessId, body: 'Alergia a amônia' },
        meta(),
      );
    },
    async 'care_note.write'(h) {
      const f = await seedCareFixture(h);
      await f.notes.createNote(
        { accountId: f.proId, tenantId: h.tenantId, roles: ['professional'], branchScope: null, professionalId: f.proId },
        f.appointmentId,
        { body: 'Evolução de atendimento registrada.' },
        meta(),
      );
    },
    async 'care_note.read'(h) {
      const f = await seedCareFixture(h);
      await f.notes.createNote(
        { accountId: f.proId, tenantId: h.tenantId, roles: ['professional'], branchScope: null, professionalId: f.proId },
        f.appointmentId,
        { body: 'Evolução de atendimento registrada.' },
        meta(),
      );
      await f.notes.listConsumerNotes(
        { accountId: f.proId, tenantId: h.tenantId, roles: ['professional'], branchScope: null, professionalId: f.proId },
        f.consumerId,
        f.businessId,
        meta(),
      );
    },
    async 'consumer.care_note.read'(h) {
      const f = await seedCareFixture(h);
      await f.notes.createNote(
        { accountId: f.proId, tenantId: h.tenantId, roles: ['professional'], branchScope: null, professionalId: f.proId },
        f.appointmentId,
        { body: 'Evolução de atendimento registrada.' },
        meta(),
      );
      await f.notes.listMyNotes(f.consumerId, f.businessId, meta());
    },
    async 'consumer_base.export'(h) {
      const f = await seedCareFixture(h);
      const nowSec = Math.floor(Date.now() / 1000);
      await exportConsumerBase(
        {
          care: recordsCare,
          spaces: h.spaces,
          enabled: async () => everyone,
          ports: () => ({
            consumer: async () => null,
            businesses: async () => [{ business_id: f.businessId, name: 'Clínica Luz', health_restrictions: true }],
          }),
        },
        { accountId: newId(), tenantId: h.tenantId, roles: ['owner'], branchScope: null, authTime: nowSec },
        { businessId: f.businessId },
        meta(),
      );
    },
  },
};
