export type NotificationGroup = 'essential' | 'reminders' | 'post_service' | 'operational' | 'engagement' | 'marketing' | 'promotional';
export type NotificationChannel = 'push' | 'sms' | 'email' | 'whatsapp' | 'inbox';
export type NotificationRecipient = 'consumer' | 'professional' | 'receptionist' | 'manager' | 'owner' | 'partner';

export interface NotificationCatalogEntry {
  code: string;
  group: NotificationGroup;
  recipients: NotificationRecipient[];
  urgent: boolean;
  allowedChannels: NotificationChannel[];
}

export const DEFAULT_CHANNEL_POLICY: NotificationChannel[] = ['push', 'sms', 'email', 'whatsapp'];

export const NOTIFICATION_CATALOG: NotificationCatalogEntry[] = [
  { code: 'appointment_confirmed', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'appointment_reminder', group: 'reminders', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'appointment_cancelled', group: 'essential', recipients: ['consumer', 'professional', 'receptionist'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'appointment_rescheduled', group: 'essential', recipients: ['consumer', 'professional'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'appointment_professional_changed', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'pre_registered_first_notice', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['sms', 'email', 'inbox'] },
  { code: 'policy_fee_applied', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'policy_fee_waived', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'payment_confirmed', group: 'essential', recipients: ['consumer', 'owner'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'review_request', group: 'post_service', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'review_request_reminder', group: 'post_service', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'review_reply', group: 'post_service', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'review_low_rating', group: 'operational', recipients: ['owner', 'manager', 'professional'], urgent: false, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'review_held', group: 'post_service', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'review_decision', group: 'post_service', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'review_decision_staff', group: 'operational', recipients: ['owner', 'manager'], urgent: false, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'security_alert', group: 'essential', recipients: ['consumer', 'owner'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'team_schedule_changed', group: 'operational', recipients: ['professional', 'receptionist', 'manager'], urgent: true, allowedChannels: ['push', 'inbox'] },
  { code: 'package_balance_expiring', group: 'engagement', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'sms_quota_warning', group: 'operational', recipients: ['owner'], urgent: false, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'chargeback_opened', group: 'essential', recipients: ['owner'], urgent: true, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'settlement_notice', group: 'operational', recipients: ['professional', 'manager', 'owner'], urgent: false, allowedChannels: ['push', 'inbox'] },
  { code: 'billing_notice', group: 'essential', recipients: ['owner'], urgent: false, allowedChannels: ['email', 'inbox', 'push'] },
  { code: 'care_consent_notice', group: 'essential', recipients: ['consumer', 'owner', 'professional'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'backoffice_notice', group: 'essential', recipients: ['owner', 'consumer'], urgent: true, allowedChannels: ['email', 'sms', 'inbox'] },
  { code: 'privacy_notice', group: 'essential', recipients: ['consumer', 'owner'], urgent: true, allowedChannels: ['email', 'sms', 'inbox'] },
  { code: 'discovery_notice', group: 'operational', recipients: ['owner', 'consumer'], urgent: false, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'subject_guardian_notice', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['sms', 'email', 'inbox'] },
  { code: 'classes_notice', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'pro_conflict_notice', group: 'operational', recipients: ['professional', 'receptionist', 'owner'], urgent: true, allowedChannels: ['push', 'inbox'] },
  { code: 'gift_card_notice', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['sms', 'email', 'inbox'] },
  { code: 'combo_step_notice', group: 'operational', recipients: ['consumer', 'professional', 'receptionist', 'owner'], urgent: true, allowedChannels: ['push', 'sms', 'inbox'] },
  { code: 'sponsored_slot_notice', group: 'operational', recipients: ['owner'], urgent: false, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'address_quote_notice', group: 'essential', recipients: ['consumer', 'receptionist'], urgent: true, allowedChannels: ['push', 'sms', 'inbox'] },
  { code: 'lessons_notice', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'events_quote_notice', group: 'essential', recipients: ['consumer', 'owner'], urgent: false, allowedChannels: ['email', 'push', 'inbox'] },
  { code: 'finance_advance_notice', group: 'operational', recipients: ['owner', 'professional'], urgent: false, allowedChannels: ['push', 'email', 'inbox'] },
  { code: 'partner_notice', group: 'operational', recipients: ['partner', 'owner'], urgent: false, allowedChannels: ['email', 'inbox'] },
  // Vaga da fila de espera (spec 014, D60): essencial, pedida pela própria pessoa.
  { code: 'waitlist_slot_available', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  // Horário ocioso com desconto (spec 014, D60): promocional, só para quem aceitou, nunca por WhatsApp (CONST 5).
  { code: 'idle_slot_offer', group: 'promotional', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'inbox'] },
  { code: 'series_created', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_rule_changed', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_paused', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_resumed', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_paused_for_no_shows', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_awaiting_payment', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_ended', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_professional_transferred', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_occurrence_in_conflict', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_occurrence_skipped', group: 'essential', recipients: ['consumer'], urgent: false, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_deposit_declined', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
  { code: 'series_price_change_notice', group: 'essential', recipients: ['consumer'], urgent: true, allowedChannels: ['push', 'sms', 'email', 'whatsapp', 'inbox'] },
];
