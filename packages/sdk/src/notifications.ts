import { koovelaFetch } from './http.ts';
import type { PreferencesPayload } from './notification-preferences.ts';

/**
 * Rotas de avisos (spec 011) para as telas. O contrato `notification.openapi.yaml` não descreve o corpo
 * das respostas, então o cliente é escrito aqui, sobre o mesmo transporte dos gerados: é ele que devolve
 * o `X-Koovela-CSRF`, sem o qual o gateway recusa toda escrita com cookie.
 */
export interface NotificationResponse<T> {
  readonly status: number;
  /** Só tem a forma `T` quando `status` é 2xx. */
  readonly data: T;
}

const read = <T>(url: string): Promise<NotificationResponse<T>> => koovelaFetch(url, { method: 'GET' });
const write = (method: 'PUT' | 'POST', url: string, body: unknown): Promise<NotificationResponse<unknown>> =>
  koovelaFetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

export const succeeded = (r: { readonly status: number }): boolean => r.status >= 200 && r.status < 300;

export interface ReminderSettings {
  readonly reminders_minutes_before: number[];
  readonly quiet_hours: { readonly start: string; readonly end: string };
  readonly short_note: string | null;
  readonly discreet_service_ids: string[];
}
export interface StaffPreferences {
  readonly new_booking_push: boolean;
  readonly changes_push: boolean;
  readonly attendance_push: boolean;
  readonly security_alerts: true;
}

export const getNotificationSettings = () => read<{ settings?: ReminderSettings }>('/v1/tenant/notification-settings');
export const saveNotificationSettings = (body: ReminderSettings) => write('PUT', '/v1/tenant/notification-settings', body);
export const getNotificationUsage = <Row>() => read<{ items?: Row[] }>('/v1/tenant/notification-usage');
export const listTeamNotifications = <Item>() => read<{ items?: Item[] }>('/v1/tenant/notifications');
export const saveStaffPreferences = (body: StaffPreferences) => write('PUT', '/v1/pro/notification-preferences', body);

export const listConsumerInbox = <Item>() => read<{ items?: Item[] }>('/v1/consumer/inbox');
export const getConsumerPreferences = () => read<PreferencesPayload>('/v1/consumer/notification-preferences');
export const saveConsumerPreferences = (body: PreferencesPayload) => write('PUT', '/v1/consumer/notification-preferences', body);
export const registerConsumerDevice = (body: { readonly channel: 'push' | 'browser'; readonly token: string }) => write('POST', '/v1/consumer/devices', body);
export const registerStaffDevice = (body: { readonly token: string }) => write('POST', '/v1/pro/devices', body);

export const saveNotificationTemplate = (code: string, body: { readonly channel: string; readonly locale: string; readonly body: string }) =>
  write('PUT', `/v1/admin/notification/templates/${encodeURIComponent(code)}`, body);
export const saveChannelPolicy = (body: { readonly order: readonly string[] }) => write('PUT', '/v1/admin/notification/channel-policy', body);
export const saveNotificationLimits = (body: { readonly daily_sms_max: number; readonly failover_threshold_pct: number }) => write('PUT', '/v1/admin/notification/limits', body);
