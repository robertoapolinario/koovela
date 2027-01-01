// Gerado por `pnpm --filter @koovela/migrations manifest` (infra/migrations/src/manifest.ts). Não edite.
import * as m_backoffice_0001_audit_flags from '../../../services/backoffice/migrations/0001_audit_flags.ts';
import * as m_backoffice_0002_tenant_projection from '../../../services/backoffice/migrations/0002_tenant_projection.ts';
import * as m_backoffice_0003_flag_env_dev_expand from '../../../services/backoffice/migrations/0003_flag_env_dev_expand.ts';
import * as m_backoffice_0004_flag_env_dev_migrate from '../../../services/backoffice/migrations/0004_flag_env_dev_migrate.ts';
import * as m_catalog_0001_catalog from '../../../services/catalog/migrations/0001_catalog.ts';
import * as m_catalog_0002_suggestions from '../../../services/catalog/migrations/0002_suggestions.ts';
import * as m_engagement_0001_reviews from '../../../services/engagement/migrations/0001_reviews.ts';
import * as m_engagement_0002_globals from '../../../services/engagement/migrations/0002_globals.ts';
import * as m_engagement_0003_publication from '../../../services/engagement/migrations/0003_publication.ts';
import * as m_engagement_0004_rating_summary from '../../../services/engagement/migrations/0004_rating_summary.ts';
import * as m_engagement_0005_replies from '../../../services/engagement/migrations/0005_replies.ts';
import * as m_engagement_0006_moderation from '../../../services/engagement/migrations/0006_moderation.ts';
import * as m_engagement_0007_moderation_globals from '../../../services/engagement/migrations/0007_moderation_globals.ts';
import * as m_engagement_0008_antifraud from '../../../services/engagement/migrations/0008_antifraud.ts';
import * as m_engagement_0009_moderation_terms_seed from '../../../services/engagement/migrations/0009_moderation_terms_seed.ts';
import * as m_engagement_0010_care_consent_tenant from '../../../services/engagement/migrations/0010_care_consent_tenant.ts';
import * as m_engagement_0011_care_consent_globals from '../../../services/engagement/migrations/0011_care_consent_globals.ts';
import * as m_engagement_0012_care_notes_tenant from '../../../services/engagement/migrations/0012_care_notes_tenant.ts';
import * as m_engagement_0013_care_alerts_tenant from '../../../services/engagement/migrations/0013_care_alerts_tenant.ts';
import * as m_engagement_0014_records_tenant from '../../../services/engagement/migrations/0014_records_tenant.ts';
import * as m_identity_0001_identity_core from '../../../services/identity/migrations/0001_identity_core.ts';
import * as m_identity_0002_staff_signup from '../../../services/identity/migrations/0002_staff_signup.ts';
import * as m_identity_0003_care_consent_otp from '../../../services/identity/migrations/0003_care_consent_otp.ts';
import * as m_notification_0001_platform from '../../../services/notification/migrations/0001_platform.ts';
import * as m_notification_0002_identity from '../../../services/notification/migrations/0002_identity.ts';
import * as m_notification_0003_tenant from '../../../services/notification/migrations/0003_tenant.ts';
import * as m_notification_0004_event_dispatch from '../../../services/notification/migrations/0004_event_dispatch.ts';
import * as m_notification_0005_owner_daily_digest from '../../../services/notification/migrations/0005_owner_daily_digest.ts';
import * as m_payments_0001_tenant from '../../../services/payments/migrations/0001_tenant.ts';
import * as m_payments_0002_saved_card from '../../../services/payments/migrations/0002_saved_card.ts';
import * as m_payments_0003_platform from '../../../services/payments/migrations/0003_platform.ts';
import * as m_payments_0004_outbox_columns from '../../../services/payments/migrations/0004_outbox_columns.ts';
import * as m_payments_0005_relax_split_part_checks from '../../../services/payments/migrations/0005_relax_split_part_checks.ts';
import * as m_payments_0006_checkout_tenant from '../../../services/payments/migrations/0006_checkout_tenant.ts';
import * as m_payments_0007_saved_cards_and_attempts from '../../../services/payments/migrations/0007_saved_cards_and_attempts.ts';
import * as m_payments_0008_relax_checkout_checks from '../../../services/payments/migrations/0008_relax_checkout_checks.ts';
import * as m_payments_0009_on_site_and_payment_requests from '../../../services/payments/migrations/0009_on_site_and_payment_requests.ts';
import * as m_payments_0010_us6_refunds_chargebacks from '../../../services/payments/migrations/0010_us6_refunds_chargebacks.ts';
import * as m_payments_0011_drop_unused_balance_tables from '../../../services/payments/migrations/0011_drop_unused_balance_tables.ts';
import * as m_payments_0012_balance_ledger from '../../../services/payments/migrations/0012_balance_ledger.ts';
import * as m_payments_0013_saved_card_consumer_ref from '../../../services/payments/migrations/0013_saved_card_consumer_ref.ts';
import * as m_payments_0014_payment_appointment_ref from '../../../services/payments/migrations/0014_payment_appointment_ref.ts';
import * as m_payments_0015_payment_branch from '../../../services/payments/migrations/0015_payment_branch.ts';
import * as m_payments_0016_reconciliation_issue_details from '../../../services/payments/migrations/0016_reconciliation_issue_details.ts';
import * as m_payments_0017_payee_owner_id from '../../../services/payments/migrations/0017_payee_owner_id.ts';
import * as m_payments_0018_payment_split_context from '../../../services/payments/migrations/0018_payment_split_context.ts';
import * as m_payments_0019_package_purchase from '../../../services/payments/migrations/0019_package_purchase.ts';
import * as m_payments_0020_converge_expand from '../../../services/payments/migrations/0020_converge_expand.ts';
import * as m_payments_0021_migrate_payment_appointment_ref from '../../../services/payments/migrations/0021_migrate_payment_appointment_ref.ts';
import * as m_payments_0022_migrate_payee_owner_id from '../../../services/payments/migrations/0022_migrate_payee_owner_id.ts';
import * as m_payments_0023_migrate_saved_card_consumer_ref from '../../../services/payments/migrations/0023_migrate_saved_card_consumer_ref.ts';
import * as m_payments_0024_outbox_id_default from '../../../services/payments/migrations/0024_outbox_id_default.ts';
import * as m_platform_0001_pings_and_outbox from '../../../services/platform/migrations/0001_pings_and_outbox.ts';
import * as m_platform_0002_incidents from '../../../services/platform/migrations/0002_incidents.ts';
import * as m_scheduling_0001_occupancy from '../../../services/scheduling/migrations/0001_occupancy.ts';
import * as m_scheduling_0002_person_occupancy_index from '../../../services/scheduling/migrations/0002_person_occupancy_index.ts';
import * as m_scheduling_0003_appointments from '../../../services/scheduling/migrations/0003_appointments.ts';
import * as m_scheduling_0004_consumer_appointments_index from '../../../services/scheduling/migrations/0004_consumer_appointments_index.ts';
import * as m_scheduling_0005_protect_concluded from '../../../services/scheduling/migrations/0005_protect_concluded.ts';
import * as m_scheduling_0006_policy from '../../../services/scheduling/migrations/0006_policy.ts';
import * as m_scheduling_0007_series from '../../../services/scheduling/migrations/0007_series.ts';
import * as m_scheduling_0008_series_price_notice from '../../../services/scheduling/migrations/0008_series_price_notice.ts';
import * as m_scheduling_0010_series_professional_end from '../../../services/scheduling/migrations/0010_series_professional_end.ts';
import * as m_scheduling_0011_series_deposit_charge from '../../../services/scheduling/migrations/0011_series_deposit_charge.ts';
import * as m_scheduling_0012_waitlist from '../../../services/scheduling/migrations/0012_waitlist.ts';
import * as m_scheduling_0013_waitlist_consumer_index from '../../../services/scheduling/migrations/0013_waitlist_consumer_index.ts';
import * as m_scheduling_0014_waitlist_settings from '../../../services/scheduling/migrations/0014_waitlist_settings.ts';
import * as m_scheduling_0015_slot_offers from '../../../services/scheduling/migrations/0015_slot_offers.ts';
import * as m_scheduling_0016_offer_optins from '../../../services/scheduling/migrations/0016_offer_optins.ts';
import * as m_scheduling_0017_offer_optin_index from '../../../services/scheduling/migrations/0017_offer_optin_index.ts';
import * as m_scheduling_0018_idle_rule from '../../../services/scheduling/migrations/0018_idle_rule.ts';
import * as m_scheduling_0019_idle_platform_limits from '../../../services/scheduling/migrations/0019_idle_platform_limits.ts';
import * as m_scheduling_0020_idle_results_index from '../../../services/scheduling/migrations/0020_idle_results_index.ts';
import * as m_scheduling_0025_policy_fee_forms from '../../../services/scheduling/migrations/0025_policy_fee_forms.ts';
import * as m_tenancy_0001_platform_registry from '../../../services/tenancy/migrations/0001_platform_registry.ts';
import * as m_tenancy_0002_migration_result_from_version from '../../../services/tenancy/migrations/0002_migration_result_from_version.ts';
import * as m_tenancy_0003_ops_action_idempotency from '../../../services/tenancy/migrations/0003_ops_action_idempotency.ts';
import * as m_tenancy_0004_business_slug_projection from '../../../services/tenancy/migrations/0004_business_slug_projection.ts';
import * as m_tenancy_0005_business_globals from '../../../services/tenancy/migrations/0005_business_globals.ts';
import * as m_tenancy_0006_business_tenant from '../../../services/tenancy/migrations/0006_business_tenant.ts';
import * as m_workforce_0001_workforce from '../../../services/workforce/migrations/0001_workforce.ts';
import * as m_workforce_0002_portfolio from '../../../services/workforce/migrations/0002_portfolio.ts';
import * as m_workforce_0003_professional_invitation from '../../../services/workforce/migrations/0003_professional_invitation.ts';
import * as m_workforce_0004_engagement_ending from '../../../services/workforce/migrations/0004_engagement_ending.ts';
import { migrationsFromManifest, type ManifestEntry } from './manifest.ts';

export const MANIFEST: readonly ManifestEntry[] = [
  { domain: 'backoffice', fileName: '0001_audit_flags.ts', path: 'services/backoffice/migrations/0001_audit_flags.ts', checksum: '8cc39052b6e9ec2d6ffb76e040e7753662a32ecf121ca31e7f7d03a7c412becf', mod: m_backoffice_0001_audit_flags },
  { domain: 'backoffice', fileName: '0002_tenant_projection.ts', path: 'services/backoffice/migrations/0002_tenant_projection.ts', checksum: '0a80a597c8feea6bfb38dbc1a63d41dd69864d5c5610e01529944faccc120388', mod: m_backoffice_0002_tenant_projection },
  { domain: 'backoffice', fileName: '0003_flag_env_dev_expand.ts', path: 'services/backoffice/migrations/0003_flag_env_dev_expand.ts', checksum: '960325aac57711fad7fdb13bd94dd727728d17fe8a6280b53b1c0fa7ea4843b3', mod: m_backoffice_0003_flag_env_dev_expand },
  { domain: 'backoffice', fileName: '0004_flag_env_dev_migrate.ts', path: 'services/backoffice/migrations/0004_flag_env_dev_migrate.ts', checksum: '0058fcd87b4c8a96cbb8d02e874352c93876dd2978f455b98c00eea5dad92c74', mod: m_backoffice_0004_flag_env_dev_migrate },
  { domain: 'catalog', fileName: '0001_catalog.ts', path: 'services/catalog/migrations/0001_catalog.ts', checksum: '1575187a5b631561edba9f5652219dc35c63f32a9624fceb4f811907da6d8e31', mod: m_catalog_0001_catalog },
  { domain: 'catalog', fileName: '0002_suggestions.ts', path: 'services/catalog/migrations/0002_suggestions.ts', checksum: '445107ed70bab0732bcce0f613d5b2fb5a3ad608421b749163e8d2e8b8cc7ac0', mod: m_catalog_0002_suggestions },
  { domain: 'engagement', fileName: '0001_reviews.ts', path: 'services/engagement/migrations/0001_reviews.ts', checksum: 'a7938843bb118cb203154df00578e5c8994e2615c282b54467f80dcacd6e4bc5', mod: m_engagement_0001_reviews },
  { domain: 'engagement', fileName: '0002_globals.ts', path: 'services/engagement/migrations/0002_globals.ts', checksum: '6315a5ac2cdef77a4fdcfd9898e769cdf2f73a3d7e141bd9672479a026a0b820', mod: m_engagement_0002_globals },
  { domain: 'engagement', fileName: '0003_publication.ts', path: 'services/engagement/migrations/0003_publication.ts', checksum: '2d2fc382a3744f497ef1438a8ecaa4496cd44a7f6f28a7f0fdbcb84953cd685d', mod: m_engagement_0003_publication },
  { domain: 'engagement', fileName: '0004_rating_summary.ts', path: 'services/engagement/migrations/0004_rating_summary.ts', checksum: 'b2da2c1e8623d8a614cffd7cddfff3667426c489d8882e133a569a800f42f35b', mod: m_engagement_0004_rating_summary },
  { domain: 'engagement', fileName: '0005_replies.ts', path: 'services/engagement/migrations/0005_replies.ts', checksum: '6bc45bf66e14b33fbcca5389d82b64a0e7f0f802c1452906e87ed1bfb1a75109', mod: m_engagement_0005_replies },
  { domain: 'engagement', fileName: '0006_moderation.ts', path: 'services/engagement/migrations/0006_moderation.ts', checksum: '2224a9ea4a74cac60e9db0d47fcedf654d76ec1d39a1675f16d9bc014b4078dd', mod: m_engagement_0006_moderation },
  { domain: 'engagement', fileName: '0007_moderation_globals.ts', path: 'services/engagement/migrations/0007_moderation_globals.ts', checksum: 'b1e8d6f3bb2ef2e8d092e4a544a46f3828d501cbf569e23e0da7042f264e590e', mod: m_engagement_0007_moderation_globals },
  { domain: 'engagement', fileName: '0008_antifraud.ts', path: 'services/engagement/migrations/0008_antifraud.ts', checksum: '734b0b2c19fb96d5e60f6b25f8a52afca9a84f578a8f6311f2d1a2a03447ceac', mod: m_engagement_0008_antifraud },
  { domain: 'engagement', fileName: '0009_moderation_terms_seed.ts', path: 'services/engagement/migrations/0009_moderation_terms_seed.ts', checksum: 'e88cb3a07d4540d3be3037870d9ba2410761bd2acc9ccedfb3752ad7c7959693', mod: m_engagement_0009_moderation_terms_seed },
  { domain: 'engagement', fileName: '0010_care_consent_tenant.ts', path: 'services/engagement/migrations/0010_care_consent_tenant.ts', checksum: '4861857e4097b57100196544fb35707c488851e6eae96e3c967a7cc6f04254e5', mod: m_engagement_0010_care_consent_tenant },
  { domain: 'engagement', fileName: '0011_care_consent_globals.ts', path: 'services/engagement/migrations/0011_care_consent_globals.ts', checksum: '51af1d2c595ae1d9a3a0ca5db0218301c97fb01251132fec38f4f815b7165369', mod: m_engagement_0011_care_consent_globals },
  { domain: 'engagement', fileName: '0012_care_notes_tenant.ts', path: 'services/engagement/migrations/0012_care_notes_tenant.ts', checksum: '1ba1b83f48242ad8f7e2d149a8e913252b2da46e13ca8655bde55e025618e247', mod: m_engagement_0012_care_notes_tenant },
  { domain: 'engagement', fileName: '0013_care_alerts_tenant.ts', path: 'services/engagement/migrations/0013_care_alerts_tenant.ts', checksum: '01fce918729dc29297c2c3fcff1d989f2ae8c3c74094c5458b12798f7a0901bc', mod: m_engagement_0013_care_alerts_tenant },
  { domain: 'engagement', fileName: '0014_records_tenant.ts', path: 'services/engagement/migrations/0014_records_tenant.ts', checksum: '5780f0b941ea0437aad83da738636526d5a00d17c7003c6bc4977d66aa691f71', mod: m_engagement_0014_records_tenant },
  { domain: 'identity', fileName: '0001_identity_core.ts', path: 'services/identity/migrations/0001_identity_core.ts', checksum: 'fd0d84fb7ffa1b19e1b3994a01f90494b15630087eb0bfc73312d9b13ac0a28c', mod: m_identity_0001_identity_core },
  { domain: 'identity', fileName: '0002_staff_signup.ts', path: 'services/identity/migrations/0002_staff_signup.ts', checksum: '8d20dba872d31af0153e5ce35cb8b38697c06bebb6c9b6ae2ab5866c43aabd14', mod: m_identity_0002_staff_signup },
  { domain: 'identity', fileName: '0003_care_consent_otp.ts', path: 'services/identity/migrations/0003_care_consent_otp.ts', checksum: '1519dd8e95e8719f1ef6e7ccf221114cd32a15d60f4cc7ca401825b434e6d86f', mod: m_identity_0003_care_consent_otp },
  { domain: 'notification', fileName: '0001_platform.ts', path: 'services/notification/migrations/0001_platform.ts', checksum: '33201d62d4f5e7303a13026777bf68de3fb6aafcda68e84530a6b68534bd454d', mod: m_notification_0001_platform },
  { domain: 'notification', fileName: '0002_identity.ts', path: 'services/notification/migrations/0002_identity.ts', checksum: 'e2c61efa37665b7a45b8a0445709c4e3de4226c967d71c414275d8942af703dc', mod: m_notification_0002_identity },
  { domain: 'notification', fileName: '0003_tenant.ts', path: 'services/notification/migrations/0003_tenant.ts', checksum: '29c8bd9232bff18d5c0f048b80fa51748c877ce8f359d3643ffd185a97d177c0', mod: m_notification_0003_tenant },
  { domain: 'notification', fileName: '0004_event_dispatch.ts', path: 'services/notification/migrations/0004_event_dispatch.ts', checksum: '346596aba98215344c62df8f82894f5150fc4572a6e7d99b77687658f9d6315e', mod: m_notification_0004_event_dispatch },
  { domain: 'notification', fileName: '0005_owner_daily_digest.ts', path: 'services/notification/migrations/0005_owner_daily_digest.ts', checksum: 'db22b6bec2f51e4f33afea612ae03d173fb7433c585bd22f6babed1e4cd75a50', mod: m_notification_0005_owner_daily_digest },
  { domain: 'payments', fileName: '0001_tenant.ts', path: 'services/payments/migrations/0001_tenant.ts', checksum: '67b416caebc1922b595957280eaa9fadba009af6209e48188b8fdc5b3ca3a7fa', mod: m_payments_0001_tenant },
  { domain: 'payments', fileName: '0002_saved_card.ts', path: 'services/payments/migrations/0002_saved_card.ts', checksum: '9e05f44fa4dc4212d9d7368746c1d1b754d828352484905d845ec49ab213e6b3', mod: m_payments_0002_saved_card },
  { domain: 'payments', fileName: '0003_platform.ts', path: 'services/payments/migrations/0003_platform.ts', checksum: 'fd2b51e8249cd72336de1d1086b78e6b7ec8ddcc3b66817596755c106477b12c', mod: m_payments_0003_platform },
  { domain: 'payments', fileName: '0004_outbox_columns.ts', path: 'services/payments/migrations/0004_outbox_columns.ts', checksum: '6b2c0de56c7695f04f016e0d7c52d3c0bedfb1c42f76932337cda5b036cfe280', mod: m_payments_0004_outbox_columns },
  { domain: 'payments', fileName: '0005_relax_split_part_checks.ts', path: 'services/payments/migrations/0005_relax_split_part_checks.ts', checksum: 'a46e71671c9fa86d83f14ea3e8eca19adc5cb425dd607a7a2727c382e7f8fa34', mod: m_payments_0005_relax_split_part_checks },
  { domain: 'payments', fileName: '0006_checkout_tenant.ts', path: 'services/payments/migrations/0006_checkout_tenant.ts', checksum: '8f7c081df4dbb7dc59c1cdca7780fc5843ad8d199b181fcf9645a1696b05b539', mod: m_payments_0006_checkout_tenant },
  { domain: 'payments', fileName: '0007_saved_cards_and_attempts.ts', path: 'services/payments/migrations/0007_saved_cards_and_attempts.ts', checksum: '4967754222fd38cfabd4b9b0a99b4f38907f59eb6c8d9c6bad578d5ecaa9966f', mod: m_payments_0007_saved_cards_and_attempts },
  { domain: 'payments', fileName: '0008_relax_checkout_checks.ts', path: 'services/payments/migrations/0008_relax_checkout_checks.ts', checksum: '751b2fee65ac3a3befad8e6b6ab03818b398b27e8587df3f919898fb026230f1', mod: m_payments_0008_relax_checkout_checks },
  { domain: 'payments', fileName: '0009_on_site_and_payment_requests.ts', path: 'services/payments/migrations/0009_on_site_and_payment_requests.ts', checksum: '5b151b5302eaa570a59ffdb547e734c23a748d74f0e692dc371bce47e513320c', mod: m_payments_0009_on_site_and_payment_requests },
  { domain: 'payments', fileName: '0010_us6_refunds_chargebacks.ts', path: 'services/payments/migrations/0010_us6_refunds_chargebacks.ts', checksum: '7922c82642b044305206de79656955b66a6826e92227baa1d3a26b96337b6c7d', mod: m_payments_0010_us6_refunds_chargebacks },
  { domain: 'payments', fileName: '0011_drop_unused_balance_tables.ts', path: 'services/payments/migrations/0011_drop_unused_balance_tables.ts', checksum: 'bc78d1e0b2518c34f6f283f13c2046635333afa30ded88f5da5bdc93d8423fbd', mod: m_payments_0011_drop_unused_balance_tables },
  { domain: 'payments', fileName: '0012_balance_ledger.ts', path: 'services/payments/migrations/0012_balance_ledger.ts', checksum: '36752e49eb75f19629f6f23b4a6168dba2d52ba7c9071bdd0633b61077f5f473', mod: m_payments_0012_balance_ledger },
  { domain: 'payments', fileName: '0013_saved_card_consumer_ref.ts', path: 'services/payments/migrations/0013_saved_card_consumer_ref.ts', checksum: 'a6672b02f6c622037d0273b2f673eb9196312361e3ffc3a0f45f601b63c8702f', mod: m_payments_0013_saved_card_consumer_ref },
  { domain: 'payments', fileName: '0014_payment_appointment_ref.ts', path: 'services/payments/migrations/0014_payment_appointment_ref.ts', checksum: '2350b2fc573d2eda7277fe41cf62c86cd3daf75324ec4433b180e8c400fa43bd', mod: m_payments_0014_payment_appointment_ref },
  { domain: 'payments', fileName: '0015_payment_branch.ts', path: 'services/payments/migrations/0015_payment_branch.ts', checksum: '1671de968831d2f1231e0c68f40b78bc859ba8f6eb0f0bcdbe20951fbc6ed048', mod: m_payments_0015_payment_branch },
  { domain: 'payments', fileName: '0016_reconciliation_issue_details.ts', path: 'services/payments/migrations/0016_reconciliation_issue_details.ts', checksum: 'a593aa83570d285a9988eb834a001910cb5f06730ecfff642cc3679d5f58b4b9', mod: m_payments_0016_reconciliation_issue_details },
  { domain: 'payments', fileName: '0017_payee_owner_id.ts', path: 'services/payments/migrations/0017_payee_owner_id.ts', checksum: 'dd8f34d79d2acc89aa2a0c87d5b70cc6c679b90040d39923c32c3cf4e0e1438b', mod: m_payments_0017_payee_owner_id },
  { domain: 'payments', fileName: '0018_payment_split_context.ts', path: 'services/payments/migrations/0018_payment_split_context.ts', checksum: '3b7b1f2175d1cb156f0dfa87ef2d9ef7f09fa4d81a84c09536b338f19fe720fe', mod: m_payments_0018_payment_split_context },
  { domain: 'payments', fileName: '0019_package_purchase.ts', path: 'services/payments/migrations/0019_package_purchase.ts', checksum: '6eccce75a193b726c32f08c971cb80ca20308de005712e6f5d86289aec0396d1', mod: m_payments_0019_package_purchase },
  { domain: 'payments', fileName: '0020_converge_expand.ts', path: 'services/payments/migrations/0020_converge_expand.ts', checksum: 'd3f9383e7c5fced97079aaa3cad7a74f64ce2f2d913c94d439dd96b02b1218a7', mod: m_payments_0020_converge_expand },
  { domain: 'payments', fileName: '0021_migrate_payment_appointment_ref.ts', path: 'services/payments/migrations/0021_migrate_payment_appointment_ref.ts', checksum: '37dbc9819177411e47cc8d98524c3e11105aed874dedf32220e397c5ce4fa17d', mod: m_payments_0021_migrate_payment_appointment_ref },
  { domain: 'payments', fileName: '0022_migrate_payee_owner_id.ts', path: 'services/payments/migrations/0022_migrate_payee_owner_id.ts', checksum: '9995e30ecba67b37c509693545b41721de1766b168b2d9dedee23cacfbda7e34', mod: m_payments_0022_migrate_payee_owner_id },
  { domain: 'payments', fileName: '0023_migrate_saved_card_consumer_ref.ts', path: 'services/payments/migrations/0023_migrate_saved_card_consumer_ref.ts', checksum: 'dbe6f20f4ec48830fba09cc0f1f2bb7a0f007257bd662f3228797f5dc8d9e972', mod: m_payments_0023_migrate_saved_card_consumer_ref },
  { domain: 'payments', fileName: '0024_outbox_id_default.ts', path: 'services/payments/migrations/0024_outbox_id_default.ts', checksum: '7675cb830db177fe79d2115ad35311960ff16512d9386ca8e21fea5e9d236fbf', mod: m_payments_0024_outbox_id_default },
  { domain: 'platform', fileName: '0001_pings_and_outbox.ts', path: 'services/platform/migrations/0001_pings_and_outbox.ts', checksum: '63601065eabe3a2fa734780126fa2ed15faf3d03c79d7ef885fca5dbd157b1f1', mod: m_platform_0001_pings_and_outbox },
  { domain: 'platform', fileName: '0002_incidents.ts', path: 'services/platform/migrations/0002_incidents.ts', checksum: '65dfe12399c92d8386e215aaff60d99f7e88ab5f3301e53e95439cc65dcf61ad', mod: m_platform_0002_incidents },
  { domain: 'scheduling', fileName: '0001_occupancy.ts', path: 'services/scheduling/migrations/0001_occupancy.ts', checksum: 'd929e305cd8eadad3840e2e05edd12a2ccc4521b0835dd6da7db9095349fdcbf', mod: m_scheduling_0001_occupancy },
  { domain: 'scheduling', fileName: '0002_person_occupancy_index.ts', path: 'services/scheduling/migrations/0002_person_occupancy_index.ts', checksum: 'f090a4c6940e8f07320bf14ab6f00307d21fdfceb54aa8046302c3929e831c48', mod: m_scheduling_0002_person_occupancy_index },
  { domain: 'scheduling', fileName: '0003_appointments.ts', path: 'services/scheduling/migrations/0003_appointments.ts', checksum: 'f811aa9fd405679c057c28acb28bc341feacc4da9ed2ed83586ca100dd0eaed5', mod: m_scheduling_0003_appointments },
  { domain: 'scheduling', fileName: '0004_consumer_appointments_index.ts', path: 'services/scheduling/migrations/0004_consumer_appointments_index.ts', checksum: '05fb8ae99c2f1ba938688cbd5ce43f936cac9a8cdfc4b9461c79a814cb54b8a2', mod: m_scheduling_0004_consumer_appointments_index },
  { domain: 'scheduling', fileName: '0005_protect_concluded.ts', path: 'services/scheduling/migrations/0005_protect_concluded.ts', checksum: 'b079544cb8b209a7eb7f56a4629877487a60d7667af4dcc6ca7af764974aaddb', mod: m_scheduling_0005_protect_concluded },
  { domain: 'scheduling', fileName: '0006_policy.ts', path: 'services/scheduling/migrations/0006_policy.ts', checksum: '5630bc46746f383097701abf7046d2efd57ab7bd6709c3e7b086c768a968e49a', mod: m_scheduling_0006_policy },
  { domain: 'scheduling', fileName: '0007_series.ts', path: 'services/scheduling/migrations/0007_series.ts', checksum: 'e384c3107e9dbadce701abaec216e9192d48529f581aa91deb70dc0fd28c571d', mod: m_scheduling_0007_series },
  { domain: 'scheduling', fileName: '0008_series_price_notice.ts', path: 'services/scheduling/migrations/0008_series_price_notice.ts', checksum: '479c6da16ed6a9d7ab70e607f8bfd685fe2f3f2a8192ffe23199c5aa35a1a9c2', mod: m_scheduling_0008_series_price_notice },
  { domain: 'scheduling', fileName: '0010_series_professional_end.ts', path: 'services/scheduling/migrations/0010_series_professional_end.ts', checksum: '9695301c8145c5e9872dc3b1754b8e4ec86bc8ae6391dbeaf0c6143e653e05cc', mod: m_scheduling_0010_series_professional_end },
  { domain: 'scheduling', fileName: '0011_series_deposit_charge.ts', path: 'services/scheduling/migrations/0011_series_deposit_charge.ts', checksum: '3b546e58b89169c5137587c37339f228b88f96eea1da2124be806b08bd9575a8', mod: m_scheduling_0011_series_deposit_charge },
  { domain: 'scheduling', fileName: '0012_waitlist.ts', path: 'services/scheduling/migrations/0012_waitlist.ts', checksum: '0d5ef40287ac941fe5c8e8b3220f046bfc734ba7f96f0c4cd8d4323fdb7356ca', mod: m_scheduling_0012_waitlist },
  { domain: 'scheduling', fileName: '0013_waitlist_consumer_index.ts', path: 'services/scheduling/migrations/0013_waitlist_consumer_index.ts', checksum: 'f6c406a302709935440732481e1218c421cef0f5b105ae39fe01b863d0c11292', mod: m_scheduling_0013_waitlist_consumer_index },
  { domain: 'scheduling', fileName: '0014_waitlist_settings.ts', path: 'services/scheduling/migrations/0014_waitlist_settings.ts', checksum: 'b9f1ba80d3e8abf805c87f456e626bcbee593a1efe999fd55cb8baa2b15453e8', mod: m_scheduling_0014_waitlist_settings },
  { domain: 'scheduling', fileName: '0015_slot_offers.ts', path: 'services/scheduling/migrations/0015_slot_offers.ts', checksum: 'c71d40cf8bac1ce47028d41bc04932da8e74d9feb6b73496442913dfe9300dda', mod: m_scheduling_0015_slot_offers },
  { domain: 'scheduling', fileName: '0016_offer_optins.ts', path: 'services/scheduling/migrations/0016_offer_optins.ts', checksum: 'ebccaf7319f4a6a69ce029ef38a5791af657e498c6aca21f1332d3942b5f82ba', mod: m_scheduling_0016_offer_optins },
  { domain: 'scheduling', fileName: '0017_offer_optin_index.ts', path: 'services/scheduling/migrations/0017_offer_optin_index.ts', checksum: '3d3afbc6c08452719272fd6922dd668cd1821e01c31db20b5f82ffdfba972d50', mod: m_scheduling_0017_offer_optin_index },
  { domain: 'scheduling', fileName: '0018_idle_rule.ts', path: 'services/scheduling/migrations/0018_idle_rule.ts', checksum: '6ef028d521b16ef413118d132ecbde23bd86caef511932a38ac6cf0cb69bf8d0', mod: m_scheduling_0018_idle_rule },
  { domain: 'scheduling', fileName: '0019_idle_platform_limits.ts', path: 'services/scheduling/migrations/0019_idle_platform_limits.ts', checksum: 'f9fdca39638c11895adfdb86ba9edd5e9749a6d4aba6180bcd279eddb770ca44', mod: m_scheduling_0019_idle_platform_limits },
  { domain: 'scheduling', fileName: '0020_idle_results_index.ts', path: 'services/scheduling/migrations/0020_idle_results_index.ts', checksum: '3ffa0f55e73f67e8915105199b0c4572a55a6434618b0d605dbf97087a0f5c60', mod: m_scheduling_0020_idle_results_index },
  { domain: 'scheduling', fileName: '0025_policy_fee_forms.ts', path: 'services/scheduling/migrations/0025_policy_fee_forms.ts', checksum: 'd1916075b29df0a24de73ff2cd5be907fc9295a87d0ac5ea0b46342328097c93', mod: m_scheduling_0025_policy_fee_forms },
  { domain: 'tenancy', fileName: '0001_platform_registry.ts', path: 'services/tenancy/migrations/0001_platform_registry.ts', checksum: 'a8cc5b8dfc73061c6a4dea4f6aba9926a4b1a37e29c89dbc30f9272e6dd93104', mod: m_tenancy_0001_platform_registry },
  { domain: 'tenancy', fileName: '0002_migration_result_from_version.ts', path: 'services/tenancy/migrations/0002_migration_result_from_version.ts', checksum: '2506f5521145853cd8de0ca65d808eff3455feea89d0ed3705d69fd41e16190e', mod: m_tenancy_0002_migration_result_from_version },
  { domain: 'tenancy', fileName: '0003_ops_action_idempotency.ts', path: 'services/tenancy/migrations/0003_ops_action_idempotency.ts', checksum: '4910d6f4e2f6595083681d06f4a7aeb89ef89338ff76a8a9212c68c8b9f0d95e', mod: m_tenancy_0003_ops_action_idempotency },
  { domain: 'tenancy', fileName: '0004_business_slug_projection.ts', path: 'services/tenancy/migrations/0004_business_slug_projection.ts', checksum: '85e507e9ede4bb178d6c4886ecffd638f2fa8d03be56a63431733608dd84415a', mod: m_tenancy_0004_business_slug_projection },
  { domain: 'tenancy', fileName: '0005_business_globals.ts', path: 'services/tenancy/migrations/0005_business_globals.ts', checksum: 'eec250b4d54e80946d0aec3b7d30ab7f5e667387fa0e52a9fce0d73ba46b6e8b', mod: m_tenancy_0005_business_globals },
  { domain: 'tenancy', fileName: '0006_business_tenant.ts', path: 'services/tenancy/migrations/0006_business_tenant.ts', checksum: '71c401057efdadc8894698dd711cb6bb82bf05c462296b68945314b579627df4', mod: m_tenancy_0006_business_tenant },
  { domain: 'workforce', fileName: '0001_workforce.ts', path: 'services/workforce/migrations/0001_workforce.ts', checksum: 'c1cf13b1824102098fbf12ee7c08364e53d2c5ee98c2ab4fd7a5440938960a75', mod: m_workforce_0001_workforce },
  { domain: 'workforce', fileName: '0002_portfolio.ts', path: 'services/workforce/migrations/0002_portfolio.ts', checksum: 'dbea68a6734b9709d3104f151816b59b6f3a2cd821b9dec4ec0f5d08964e4871', mod: m_workforce_0002_portfolio },
  { domain: 'workforce', fileName: '0003_professional_invitation.ts', path: 'services/workforce/migrations/0003_professional_invitation.ts', checksum: 'cfaf26de5dcb075eae27648036738926e01de0877940f33ecc0369fcd6bc299c', mod: m_workforce_0003_professional_invitation },
  { domain: 'workforce', fileName: '0004_engagement_ending.ts', path: 'services/workforce/migrations/0004_engagement_ending.ts', checksum: '1892f27c91484bfc2dc1b7e3d0d6fe1e7e3321104f5c2d98c6151efc7c86edf9', mod: m_workforce_0004_engagement_ending },
];

/** Todas as migrações do repositório, embutidas no bundle. */
export const BUNDLED_MIGRATIONS = migrationsFromManifest(MANIFEST);
