// Gerado por `pnpm rbac:generate` de packages/contracts/openapi/*.yaml. Não edite.

export const ROUTES: readonly { readonly method: string; readonly path: string; readonly action: string }[] = [
  {
    "method": "POST",
    "path": "/v1/consumer/businesses/{slug}/appointments",
    "action": "appointment.create"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/appointments",
    "action": "schedule.own.view"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/appointments/{appointment_id}",
    "action": "schedule.own.view"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/confirm",
    "action": "appointment.create"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/reschedule",
    "action": "appointment.cancel"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/cancel",
    "action": "appointment.cancel"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/appointments/{appointment_id}/ics",
    "action": "schedule.own.view"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/agenda",
    "action": "schedule.others.view"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/agenda/stream",
    "action": "schedule.others.view"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/clients/search",
    "action": "appointment.create"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments",
    "action": "appointment.create"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/appointments/{appointment_id}",
    "action": "schedule.others.view"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/appointments/{appointment_id}/history",
    "action": "schedule.others.view"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/check-in",
    "action": "scheduling.appointment.attend"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/check-out",
    "action": "scheduling.appointment.attend"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/no-show",
    "action": "scheduling.appointment.attend"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/correct-no-show",
    "action": "scheduling.appointment.attend"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/reschedule",
    "action": "appointment.cancel"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/cancel",
    "action": "appointment.cancel"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/change-professional",
    "action": "scheduling.appointment.reassign"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/appointments/affected",
    "action": "schedule.others.view"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/affected/resolve",
    "action": "scheduling.appointment.reassign"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/appointments/pending-records",
    "action": "schedule.others.view"
  },
  {
    "method": "GET",
    "path": "/v1/pro/agenda",
    "action": "schedule.own.view"
  },
  {
    "method": "GET",
    "path": "/v1/internal/scheduling/appointments/in-window",
    "action": "internal.scheduling.appointment.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/appointments/states",
    "action": "internal.scheduling.appointment.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/scheduling/appointments/{appointment_id}/payment-context",
    "action": "internal.scheduling.appointment.read"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}/availability",
    "action": "public.availability.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/availability",
    "action": "scheduling.availability.staff_read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/scheduling/settings",
    "action": "scheduling.settings.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/scheduling/settings",
    "action": "scheduling.settings.update"
  },
  {
    "method": "GET",
    "path": "/v1/internal/scheduling/settings",
    "action": "internal.scheduling.settings.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/occupancies/holds",
    "action": "internal.scheduling.occupancy.write"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/occupancies/{occupancy_id}/extend",
    "action": "internal.scheduling.occupancy.write"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/occupancies/{occupancy_id}/confirm",
    "action": "internal.scheduling.occupancy.write"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/occupancies",
    "action": "internal.scheduling.occupancy.write"
  },
  {
    "method": "GET",
    "path": "/v1/internal/scheduling/occupancies",
    "action": "internal.scheduling.occupancy.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/occupancies/{occupancy_id}/release",
    "action": "internal.scheduling.occupancy.write"
  },
  {
    "method": "GET",
    "path": "/v1/admin/audit/records",
    "action": "audit.search"
  },
  {
    "method": "GET",
    "path": "/v1/admin/audit/queries",
    "action": "audit.search"
  },
  {
    "method": "GET",
    "path": "/v1/admin/audit/queries/{query_id}",
    "action": "audit.search"
  },
  {
    "method": "POST",
    "path": "/v1/admin/audit/exports",
    "action": "audit.export"
  },
  {
    "method": "GET",
    "path": "/v1/admin/audit/exports/{query_id}/download",
    "action": "audit.export"
  },
  {
    "method": "GET",
    "path": "/v1/admin/audit/seals",
    "action": "audit.seals.read"
  },
  {
    "method": "POST",
    "path": "/v1/admin/audit/dpo-access",
    "action": "audit.dpo_temporary_access"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/audit/records",
    "action": "tenant_audit.search"
  },
  {
    "method": "GET",
    "path": "/v1/admin/flags",
    "action": "feature_flag.read"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/flags/{flag_key}",
    "action": "feature_flag.change"
  },
  {
    "method": "GET",
    "path": "/v1/admin/flags/{flag_key}/versions",
    "action": "feature_flag.read"
  },
  {
    "method": "POST",
    "path": "/v1/admin/flags/{flag_key}/revert",
    "action": "feature_flag.change"
  },
  {
    "method": "GET",
    "path": "/v1/flags",
    "action": "public.flags.evaluate"
  },
  {
    "method": "POST",
    "path": "/v1/internal/backoffice/audit/records",
    "action": "internal.backoffice.audit_record"
  },
  {
    "method": "POST",
    "path": "/v1/internal/backoffice/audit/seals/{date}/verify",
    "action": "internal.backoffice.audit_verify"
  },
  {
    "method": "POST",
    "path": "/v1/internal/backoffice/flags/hygiene",
    "action": "internal.backoffice.flags_hygiene"
  },
  {
    "method": "POST",
    "path": "/v1/onboarding/clients",
    "action": "onboarding.start"
  },
  {
    "method": "GET",
    "path": "/v1/onboarding/progress",
    "action": "onboarding.progress.read"
  },
  {
    "method": "GET",
    "path": "/v1/verticals",
    "action": "public.vertical.list"
  },
  {
    "method": "GET",
    "path": "/v1/cep/{cep}",
    "action": "public.cep.lookup"
  },
  {
    "method": "GET",
    "path": "/v1/slugs/availability",
    "action": "public.slug.check"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/client-profile",
    "action": "tenant.client_profile.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/client-profile",
    "action": "tenant.client_profile.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/cnpj-lookup/{cnpj}",
    "action": "tenant.cnpj.lookup"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/terms",
    "action": "tenant.terms.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/terms",
    "action": "tenant.terms.accept"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/businesses",
    "action": "business.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/businesses",
    "action": "business.create"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/businesses/{business_id}",
    "action": "business.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/businesses/{business_id}/readiness",
    "action": "business.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/businesses/{business_id}/publish",
    "action": "business.publish"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/businesses/{business_id}/unpublish",
    "action": "business.unpublish"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/businesses/{business_id}/media",
    "action": "business.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/businesses/{business_id}/qr",
    "action": "business.qr.download"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/branches",
    "action": "branch.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/branches",
    "action": "branch.create"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/branches/{branch_id}",
    "action": "branch.update"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/branches/{branch_id}/clone",
    "action": "branch.clone"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/branches/{branch_id}/state",
    "action": "branch.change_state"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/branches/{branch_id}/opening-hours",
    "action": "branch.hours.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/branches/{branch_id}/opening-hours",
    "action": "branch.hours.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/branches/{branch_id}/holiday-suggestions",
    "action": "branch.hours.read"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}",
    "action": "public.business.read"
  },
  {
    "method": "POST",
    "path": "/v1/public/{slug}/visits",
    "action": "public.business.visit"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/businesses/{business_id}/visits",
    "action": "business.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/tenancy/terms-status",
    "action": "internal.tenancy.terms_status"
  },
  {
    "method": "POST",
    "path": "/v1/internal/tenancy/terms-documents",
    "action": "internal.tenancy.terms_publish"
  },
  {
    "method": "POST",
    "path": "/v1/internal/tenancy/fake-events",
    "action": "internal.tenancy.fake_event"
  },
  {
    "method": "GET",
    "path": "/v1/internal/tenancy/branches/{branch_id}/hours",
    "action": "internal.tenancy.branch_hours_read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/tenancy/businesses/summary",
    "action": "internal.tenancy.businesses_summary_read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/tenancy/businesses/{business_id}/document",
    "action": "internal.tenancy.business_document"
  },
  {
    "method": "GET",
    "path": "/v1/admin/settings/health-deposit-range",
    "action": "tenancy_setting.health_deposit_range.read"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/settings/health-deposit-range",
    "action": "tenancy_setting.health_deposit_range.update"
  },
  {
    "method": "POST",
    "path": "/v1/admin/slugs/{slug}/change",
    "action": "slug.change_by_support"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/care-consents",
    "action": "consumer.care_consent.read"
  },
  {
    "method": "PUT",
    "path": "/v1/consumer/care-consents/{business_id}",
    "action": "consumer.care_consent.decide"
  },
  {
    "method": "GET",
    "path": "/v1/a/care-consent/{token}",
    "action": "public.care_consent.read"
  },
  {
    "method": "POST",
    "path": "/v1/a/care-consent/{token}/decision",
    "action": "public.care_consent.decide"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/care/settings",
    "action": "care.settings.manage"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/care/settings",
    "action": "care.settings.manage"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/care/consent-requests",
    "action": "care.consent.request"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/care/consent-requests",
    "action": "care.consent.request"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/care/consent-requests/{request_id}/otp",
    "action": "care.consent.request"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/care-notes",
    "action": "consumer.care_note.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/care/templates",
    "action": "care_note.write"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/care-notes",
    "action": "care_note.write"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/care-note-photos",
    "action": "care_note.write"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/care-notes/{note_id}",
    "action": "care_note.write"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/care-notes/{note_id}/addenda",
    "action": "care_note.write"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/consumers/{consumer_id}/care-notes",
    "action": "care_note.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/consumers/{consumer_id}/care-alerts",
    "action": "care_alert.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/consumers/{consumer_id}/care-alerts",
    "action": "care_alert.write"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/care-alerts/{alert_id}",
    "action": "care_alert.write"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/consumers",
    "action": "consumer_base.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/consumers/export",
    "action": "consumer_base.export"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/consumers/{consumer_id}/record",
    "action": "consumer_record.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/consumers/{consumer_id}/profile",
    "action": "consumer_record.write"
  },
  {
    "method": "POST",
    "path": "/v1/internal/engagement/care-consents/link",
    "action": "internal.engagement.care_consent_link"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/catalog/groups",
    "action": "catalog.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/catalog/groups",
    "action": "catalog.group.manage"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/catalog/groups/{group_id}",
    "action": "catalog.group.manage"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/catalog/groups/{group_id}",
    "action": "catalog.group.manage"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/catalog/services",
    "action": "catalog.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/catalog/services",
    "action": "catalog.service.create"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/catalog/services/{service_id}",
    "action": "catalog.service.update"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/catalog/services/{service_id}",
    "action": "catalog.service.delete"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/catalog/services/{service_id}/photos",
    "action": "catalog.service.photo.manage"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/catalog/services/{service_id}/photos/{media_id}",
    "action": "catalog.service.photo.manage"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/catalog/services/{service_id}/branches/{branch_id}",
    "action": "catalog.branch_price.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/catalog/services/{service_id}/versions",
    "action": "catalog.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/catalog/combos",
    "action": "catalog.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/catalog/combos",
    "action": "catalog.combo.manage"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/catalog/combos/{combo_id}",
    "action": "catalog.combo.manage"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/catalog/packages",
    "action": "catalog.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/catalog/packages",
    "action": "catalog.package.manage"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/catalog/packages/{package_id}",
    "action": "catalog.package.manage"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/catalog/suggestions",
    "action": "catalog.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/catalog/import",
    "action": "catalog.import"
  },
  {
    "method": "GET",
    "path": "/v1/admin/catalog/suggestions",
    "action": "admin.catalog.suggestions.read"
  },
  {
    "method": "POST",
    "path": "/v1/admin/catalog/suggestions",
    "action": "admin.catalog.suggestions.manage"
  },
  {
    "method": "PATCH",
    "path": "/v1/admin/catalog/suggestions/{suggestion_id}",
    "action": "admin.catalog.suggestions.manage"
  },
  {
    "method": "DELETE",
    "path": "/v1/admin/catalog/suggestions/{suggestion_id}",
    "action": "admin.catalog.suggestions.manage"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}/catalog",
    "action": "public.catalog.read"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}/catalog/items/{item_kind}/{item_id}",
    "action": "public.catalog.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/catalog/services/{service_id}/version",
    "action": "internal.catalog.version.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/catalog/packages/{package_id}/version",
    "action": "internal.catalog.version.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/catalog/versions/{version_id}",
    "action": "internal.catalog.version.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/catalog/combos/{combo_id}/plan",
    "action": "internal.catalog.version.read"
  },
  {
    "method": "GET",
    "path": "/v1/health",
    "action": "public.health.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/audit/export-provisional",
    "action": "internal.identity.audit_export"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/consumers/pre-register",
    "action": "internal.identity.consumer.pre_register"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/consumers/lookup-by-phone",
    "action": "internal.identity.consumer.lookup"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/care-consent/otp",
    "action": "internal.identity.care_otp_issue"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/care-consent/otp/verify",
    "action": "internal.identity.care_otp_verify"
  },
  {
    "method": "GET",
    "path": "/v1/internal/identity/jwks",
    "action": "internal.identity.jwks"
  },
  {
    "method": "GET",
    "path": "/v1/internal/identity/authz-context",
    "action": "internal.identity.authz_context"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/privileged-actions",
    "action": "internal.identity.privileged_action"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/platform-admins",
    "action": "internal.identity.platform_admin_bootstrap"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/owners",
    "action": "internal.identity.owner_invite"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/signup",
    "action": "public.staff.signup"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/signup/confirm",
    "action": "public.staff.signup_confirm"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/tenant-owners",
    "action": "internal.identity.tenant_owner_grant"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/people/resolve",
    "action": "internal.identity.people_resolve"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/staff/invite",
    "action": "internal.identity.staff_invite"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/staff/contacts",
    "action": "internal.identity.staff_contacts"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/staff/names",
    "action": "internal.identity.staff_names"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/staff/accepted-invitations",
    "action": "internal.identity.staff_accepted_invitations"
  },
  {
    "method": "POST",
    "path": "/v1/internal/identity/staff/revoke-role",
    "action": "internal.identity.staff_revoke_role"
  },
  {
    "method": "POST",
    "path": "/v1/auth/otp/request",
    "action": "public.otp.request"
  },
  {
    "method": "POST",
    "path": "/v1/auth/otp/verify",
    "action": "public.otp.verify"
  },
  {
    "method": "GET",
    "path": "/v1/auth/otp/{challenge_id}/delivery",
    "action": "public.otp.delivery"
  },
  {
    "method": "POST",
    "path": "/v1/webhooks/sms/delivery",
    "action": "webhook.sms.delivery"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/login",
    "action": "public.staff.login"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/mfa",
    "action": "public.staff.mfa"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/mfa/totp/enroll",
    "action": "public.staff.mfa"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/mfa/totp/confirm",
    "action": "public.staff.mfa"
  },
  {
    "method": "POST",
    "path": "/v1/auth/passkey/options",
    "action": "public.passkey.options"
  },
  {
    "method": "POST",
    "path": "/v1/auth/passkey/verify",
    "action": "public.passkey.verify"
  },
  {
    "method": "POST",
    "path": "/v1/auth/refresh",
    "action": "session.refresh"
  },
  {
    "method": "POST",
    "path": "/v1/auth/step-up",
    "action": "session.step_up"
  },
  {
    "method": "POST",
    "path": "/v1/auth/switch-tenant",
    "action": "session.switch_tenant"
  },
  {
    "method": "GET",
    "path": "/v1/me/sessions",
    "action": "self.sessions.list"
  },
  {
    "method": "DELETE",
    "path": "/v1/me/sessions/{session_id}",
    "action": "self.sessions.revoke"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/me",
    "action": "consumer.profile.read"
  },
  {
    "method": "PATCH",
    "path": "/v1/consumer/me",
    "action": "consumer.profile.update"
  },
  {
    "method": "POST",
    "path": "/v1/auth/email/confirm",
    "action": "public.email.confirm"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/me/deletion/otp",
    "action": "consumer.account.delete"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/me/phone",
    "action": "consumer.phone.change"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/me/phone/confirm",
    "action": "consumer.phone.change"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/me/deletion",
    "action": "consumer.account.delete"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/team",
    "action": "team.view"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/team/invitations/{invitation_id}",
    "action": "team.invite"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/team/invitations",
    "action": "team.invite"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/team/members/{membership_id}",
    "action": "team.update_role"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/team/members/{membership_id}",
    "action": "team.remove"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/team/members/{membership_id}/sessions",
    "action": "team.revoke_sessions"
  },
  {
    "method": "POST",
    "path": "/v1/invitations/{token}/accept",
    "action": "public.invitation.accept"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/support-sessions",
    "action": "support_session.list_for_tenant"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/support-sessions/active",
    "action": "support_session.banner"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/support-sessions/{id}/end",
    "action": "support_session.end_by_tenant"
  },
  {
    "method": "POST",
    "path": "/v1/admin/support-sessions",
    "action": "support_session.open"
  },
  {
    "method": "GET",
    "path": "/v1/admin/support-sessions",
    "action": "support_session.open"
  },
  {
    "method": "POST",
    "path": "/v1/admin/support-sessions/{id}/end",
    "action": "support_session.end_by_agent"
  },
  {
    "method": "GET",
    "path": "/v1/admin/me",
    "action": "platform_admin.me"
  },
  {
    "method": "POST",
    "path": "/v1/admin/staff/{account_id}/mfa-reset",
    "action": "staff.mfa.reset"
  },
  {
    "method": "POST",
    "path": "/v1/auth/staff/activate",
    "action": "public.staff.activate"
  },
  {
    "method": "GET",
    "path": "/v1/admin/platform-admins",
    "action": "platform_admin.list"
  },
  {
    "method": "POST",
    "path": "/v1/admin/platform-admins",
    "action": "platform_admin.create"
  },
  {
    "method": "POST",
    "path": "/v1/admin/platform-admins/{account_id}/deactivate",
    "action": "platform_admin.deactivate"
  },
  {
    "method": "POST",
    "path": "/v1/internal/notifications",
    "action": "internal.notification.request"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/notification-preferences",
    "action": "consumer.notification.preferences.read"
  },
  {
    "method": "PUT",
    "path": "/v1/consumer/notification-preferences",
    "action": "consumer.notification.preferences.update"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/inbox",
    "action": "consumer.notification.inbox.read"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/devices",
    "action": "consumer.notification.device.register"
  },
  {
    "method": "POST",
    "path": "/v1/unsubscribe/{signed}",
    "action": "public.notification.unsubscribe"
  },
  {
    "method": "GET",
    "path": "/v1/a/{token}",
    "action": "public.appointment.manage.read"
  },
  {
    "method": "POST",
    "path": "/v1/a/{token}/confirm-attendance",
    "action": "public.appointment.manage.confirm"
  },
  {
    "method": "POST",
    "path": "/v1/a/{token}/otp/request",
    "action": "public.appointment.manage.change"
  },
  {
    "method": "POST",
    "path": "/v1/a/{token}/{action}",
    "action": "public.appointment.manage.change"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/notification-settings",
    "action": "notification.settings.update"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/notification-settings",
    "action": "notification.settings.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/notification-usage",
    "action": "notification.usage.read"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/notification/templates/{code}",
    "action": "notification.template.update"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/notification/channel-policy",
    "action": "notification.channel_policy.update"
  },
  {
    "method": "GET",
    "path": "/v1/admin/notification/limits",
    "action": "ops.notification.limits.update"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/notification/limits",
    "action": "ops.notification.limits.update"
  },
  {
    "method": "POST",
    "path": "/v1/webhooks/notification/{provider}",
    "action": "public.notification.provider_webhook"
  },
  {
    "method": "GET",
    "path": "/v1/pro/notification-preferences",
    "action": "pro.notification.preferences"
  },
  {
    "method": "PUT",
    "path": "/v1/pro/notification-preferences",
    "action": "pro.notification.preferences"
  },
  {
    "method": "POST",
    "path": "/v1/pro/devices",
    "action": "pro.notification.preferences"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/notifications",
    "action": "tenant.notification.inbox.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/notifications/stream",
    "action": "tenant.notification.inbox.read"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/payments",
    "action": "consumer.payment.create"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/cards",
    "action": "consumer.card.list"
  },
  {
    "method": "DELETE",
    "path": "/v1/consumer/cards/{card_id}",
    "action": "consumer.card.remove"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/cards/{card_id}/grant-recurring-consent",
    "action": "consumer.card.consent"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/cards/{card_id}/revoke-recurring-consent",
    "action": "consumer.card.remove"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/balances",
    "action": "consumer.balance.list"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/businesses/{slug}/balances",
    "action": "consumer.balance.list"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/packages/{package_id}/payments",
    "action": "consumer.payment.create"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/payment-requests/{request_id}",
    "action": "consumer.payment_request.read"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/payment-requests/{request_id}/payments",
    "action": "consumer.payment.create"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/payees",
    "action": "payments.payee.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/payees",
    "action": "payments.payee.register"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/payees/{payee_id}/bank-account",
    "action": "payments.payee.change_bank_account"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/appointments/{appointment_id}/on-site-payments",
    "action": "payments.on_site.record"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/payments/{payment_id}/void",
    "action": "payments.on_site.void"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/payments/{payment_id}/refunds",
    "action": "payments.refund.manual"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/payment-requests",
    "action": "payments.payment_request.create"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/chargebacks",
    "action": "payments.tenant_chargebacks.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/consumers/{consumer_id}/balances",
    "action": "payments.consumer_balance.list"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/finance/summary",
    "action": "payments.finance.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/payments/balances/{account_id}/{op}",
    "action": "internal.payments.balance.write"
  },
  {
    "method": "GET",
    "path": "/v1/internal/payments/consumers/{consumer_id}/recurring-consent",
    "action": "internal.payments.card_consent.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/payments/appointments/{appointment_id}/recurring-charge",
    "action": "internal.payments.recurring_charge.create"
  },
  {
    "method": "GET",
    "path": "/v1/internal/payments/idle-fee",
    "action": "internal.payments.idle_fee.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/payments/idle-fee/charged",
    "action": "internal.payments.idle_fee.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/payments/metrics",
    "action": "internal.payments.metrics.read"
  },
  {
    "method": "GET",
    "path": "/v1/admin/payments/reconciliation/issues",
    "action": "payments.reconciliation.read"
  },
  {
    "method": "POST",
    "path": "/v1/admin/payments/reconciliation/issues/{issue_id}/close",
    "action": "payments.reconciliation.close"
  },
  {
    "method": "GET",
    "path": "/v1/admin/payments/fee-config",
    "action": "payments.fee_config.update"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/payments/fee-config",
    "action": "payments.fee_config.update"
  },
  {
    "method": "POST",
    "path": "/v1/admin/payments/fee-config/{version_id}/approve",
    "action": "payments.fee_config.update"
  },
  {
    "method": "POST",
    "path": "/v1/admin/payments/{payment_id}/refunds",
    "action": "payments.refund.manual"
  },
  {
    "method": "GET",
    "path": "/v1/admin/payments/chargebacks",
    "action": "payments.chargebacks.read"
  },
  {
    "method": "POST",
    "path": "/v1/webhooks/psp/{provider}",
    "action": "public.payments.psp_webhook"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/policy",
    "action": "policy.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/policy",
    "action": "policy.update"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/policy/preview",
    "action": "policy.read"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/policy/no-show-counter",
    "action": "policy.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/scheduling/policy/evaluate",
    "action": "internal.scheduling.policy.evaluate"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/fees/{fee_id}/waive",
    "action": "policy.fee.waive"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/disputes",
    "action": "policy.dispute.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/disputes/{dispute_id}/decide",
    "action": "policy.dispute.decide"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/disputes",
    "action": "consumer.policy.dispute.open"
  },
  {
    "method": "PUT",
    "path": "/v1/ops/scheduling/fee-forms",
    "action": "ops.scheduling.fee_forms.update"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}/reviews",
    "action": "public.review.read"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}/ratings",
    "action": "public.review.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/ratings",
    "action": "internal.review.ratings"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/appointments/{appointment_id}/review",
    "action": "consumer.review.read"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/review",
    "action": "consumer.review.create"
  },
  {
    "method": "PATCH",
    "path": "/v1/consumer/appointments/{appointment_id}/review",
    "action": "consumer.review.edit"
  },
  {
    "method": "DELETE",
    "path": "/v1/consumer/appointments/{appointment_id}/review",
    "action": "consumer.review.remove"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/reviews",
    "action": "engagement.review.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/reviews/{review_id}/reply",
    "action": "review.reply"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/reviews/{review_id}/report",
    "action": "engagement.review.report"
  },
  {
    "method": "GET",
    "path": "/v1/admin/reviews/moderation",
    "action": "admin.review.queue"
  },
  {
    "method": "POST",
    "path": "/v1/admin/reviews/{review_id}/decision",
    "action": "admin.review.moderate"
  },
  {
    "method": "GET",
    "path": "/v1/admin/reviews/terms",
    "action": "admin.review.terms.read"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/reviews/terms",
    "action": "admin.review.terms.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/reviews/settings",
    "action": "engagement.review.settings"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/reviews/settings",
    "action": "engagement.review.settings"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/appointments/{appointment_id}/series",
    "action": "consumer.series.create"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/series",
    "action": "consumer.series.list"
  },
  {
    "method": "GET",
    "path": "/v1/pro/series-marks",
    "action": "schedule.own.view"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/series",
    "action": "scheduling.series.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/series",
    "action": "scheduling.series.create"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/series/settings",
    "action": "scheduling.series.configure"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/series/settings",
    "action": "scheduling.series.configure"
  },
  {
    "method": "POST",
    "path": "/v1/series/{series_id}/occurrences/{sequence}/{action}",
    "action": "series.occurrence.change"
  },
  {
    "method": "POST",
    "path": "/v1/series/{series_id}/{command}",
    "action": "series.command"
  },
  {
    "method": "POST",
    "path": "/v1/internal/tenancy/audit/export-provisional",
    "action": "internal.tenancy.audit_export"
  },
  {
    "method": "POST",
    "path": "/v1/internal/tenancy/tenants",
    "action": "internal.tenancy.provision"
  },
  {
    "method": "GET",
    "path": "/v1/internal/tenancy/tenants/{tenant_id}",
    "action": "internal.tenancy.status"
  },
  {
    "method": "POST",
    "path": "/v1/internal/tenancy/tenants/{tenant_id}/transitions",
    "action": "internal.tenancy.transition"
  },
  {
    "method": "GET",
    "path": "/v1/admin/tenancy/tenants",
    "action": "ops.tenancy.list"
  },
  {
    "method": "POST",
    "path": "/v1/admin/tenancy/actions",
    "action": "ops.tenancy.action"
  },
  {
    "method": "GET",
    "path": "/v1/admin/tenancy/migration-runs",
    "action": "ops.tenancy.migration_runs"
  },
  {
    "method": "GET",
    "path": "/v1/admin/tenancy/migration-runs/{run_id}/failures",
    "action": "ops.tenancy.migration_runs"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/businesses/{slug}/waitlist",
    "action": "consumer.waitlist.join"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/waitlist",
    "action": "consumer.waitlist.list"
  },
  {
    "method": "DELETE",
    "path": "/v1/consumer/waitlist/{entry_id}",
    "action": "consumer.waitlist.leave"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/offers/{offer_id}",
    "action": "consumer.offer.read"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/offers/{offer_id}/accept",
    "action": "consumer.offer.accept"
  },
  {
    "method": "POST",
    "path": "/v1/consumer/offers/{offer_id}/dismiss",
    "action": "consumer.offer.dismiss"
  },
  {
    "method": "GET",
    "path": "/v1/consumer/offer-optins",
    "action": "consumer.offer.optin"
  },
  {
    "method": "PUT",
    "path": "/v1/consumer/offer-optins",
    "action": "consumer.offer.optin"
  },
  {
    "method": "POST",
    "path": "/v1/public/offer-optins/unsubscribe/{signed}",
    "action": "public.offer.unsubscribe"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/waitlist",
    "action": "scheduling.waitlist.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/waitlist/{entry_id}/book",
    "action": "scheduling.waitlist.book"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/waitlist/settings",
    "action": "scheduling.waitlist.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/waitlist/settings",
    "action": "scheduling.waitlist.settings"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/idle-rule",
    "action": "scheduling.idle_rule.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/idle-rule",
    "action": "scheduling.idle_rule.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/idle-rule/results",
    "action": "scheduling.idle_rule.read"
  },
  {
    "method": "GET",
    "path": "/v1/admin/idle-limits",
    "action": "scheduling.idle_limits.read"
  },
  {
    "method": "PUT",
    "path": "/v1/admin/idle-limits",
    "action": "scheduling.idle_limits.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/professionals",
    "action": "workforce.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/professionals",
    "action": "workforce.professional.create"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/professionals/{professional_id}",
    "action": "workforce.read"
  },
  {
    "method": "PATCH",
    "path": "/v1/tenant/professionals/{professional_id}",
    "action": "workforce.professional.update"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/professionals/{professional_id}/services",
    "action": "workforce.professional.services.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/professionals/{professional_id}/schedules",
    "action": "workforce.schedule.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/professionals/{professional_id}/schedules",
    "action": "workforce.schedule.update"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/professionals/{professional_id}/schedules/{schedule_id}",
    "action": "workforce.schedule.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/time-off",
    "action": "workforce.time_off.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/time-off",
    "action": "workforce.time_off.create"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/time-off/{time_off_id}/decision",
    "action": "workforce.time_off.decide"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/time-off/{time_off_id}",
    "action": "workforce.time_off.cancel"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/shift-swaps",
    "action": "workforce.swap.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/shift-swaps",
    "action": "workforce.swap.propose"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/shift-swaps/{swap_id}/{step}",
    "action": "workforce.swap.progress"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/commission/settings",
    "action": "workforce.commission.read"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/commission/settings",
    "action": "workforce.commission.settings.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/commission/rules",
    "action": "workforce.commission.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/commission/rules",
    "action": "workforce.commission.rule.update"
  },
  {
    "method": "DELETE",
    "path": "/v1/tenant/commission/rules/{rule_id}",
    "action": "workforce.commission.rule.update"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/commission/simulate",
    "action": "workforce.commission.simulate"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/professionals/{professional_id}/commissions",
    "action": "workforce.commission.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/professionals/{professional_id}/end",
    "action": "workforce.engagement.end"
  },
  {
    "method": "GET",
    "path": "/v1/pro/commissions",
    "action": "workforce.commission.self.read"
  },
  {
    "method": "GET",
    "path": "/v1/pro/profile",
    "action": "workforce.profile.self.read"
  },
  {
    "method": "PATCH",
    "path": "/v1/pro/profile",
    "action": "workforce.profile.self.update"
  },
  {
    "method": "POST",
    "path": "/v1/pro/profile/photo",
    "action": "workforce.profile.self.update"
  },
  {
    "method": "GET",
    "path": "/v1/pro/portfolio",
    "action": "workforce.profile.self.read"
  },
  {
    "method": "POST",
    "path": "/v1/pro/portfolio",
    "action": "workforce.profile.self.update"
  },
  {
    "method": "DELETE",
    "path": "/v1/pro/portfolio/{photo_id}",
    "action": "workforce.profile.self.update"
  },
  {
    "method": "GET",
    "path": "/v1/tenant/portfolio",
    "action": "workforce.read"
  },
  {
    "method": "POST",
    "path": "/v1/tenant/portfolio/{photo_id}/decision",
    "action": "workforce.professional.update"
  },
  {
    "method": "PUT",
    "path": "/v1/tenant/portfolio/settings",
    "action": "workforce.professional.update"
  },
  {
    "method": "GET",
    "path": "/v1/public/{slug}/professionals",
    "action": "public.professionals.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/workforce/professionals/{professional_id}",
    "action": "internal.workforce.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/workforce/professionals/{professional_id}/work-intervals",
    "action": "internal.workforce.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/workforce/eligible-professionals",
    "action": "internal.workforce.read"
  },
  {
    "method": "GET",
    "path": "/v1/internal/workforce/professionals/{professional_id}/time-off/check",
    "action": "internal.workforce.read"
  },
  {
    "method": "POST",
    "path": "/v1/internal/workforce/commission/quote",
    "action": "internal.workforce.commission.quote"
  }
];
