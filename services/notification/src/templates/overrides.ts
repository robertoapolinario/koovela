import type { Kysely } from 'kysely';
import { fromJson, type NotificationGlobalDb } from '../db.ts';

export interface ActiveTemplateOverride {
  readonly channel: string;
  readonly version: number;
  readonly subject: string | null;
  readonly body: string;
}

/**
 * Carrega a versão vigente mais recente de cada canal para `(code, locale)` em `notification_template_version`.
 * Sem linha gravada, devolve mapa vazio e o envio usa o modelo padrão em `render.ts`.
 */
export async function loadActiveTemplates(
  globalDb: Kysely<NotificationGlobalDb>,
  code: string,
  locale = 'pt-BR',
  now: Date = new Date(),
): Promise<Map<string, ActiveTemplateOverride>> {
  const rows = await globalDb
    .selectFrom('notification_template_version')
    .select(['channel', 'version', 'subject', 'body'])
    .where('code', '=', code)
    .where('locale', '=', locale)
    .where('valid_from', '<=', now)
    .orderBy('version', 'desc')
    .execute();

  const latest = new Map<string, ActiveTemplateOverride>();
  for (const r of rows) {
    if (!latest.has(r.channel)) {
      latest.set(r.channel, {
        channel: r.channel,
        version: Number(r.version),
        subject: r.subject,
        body: r.body,
      });
    }
  }
  return latest;
}

/**
 * Carrega a ordem vigente dos canais em `notification_channel_policy` (G21).
 * Sem política ativa gravada, devolve `null` e o envio mantém a ordem padrão.
 */
export async function loadActiveChannelPolicy(globalDb: Kysely<NotificationGlobalDb>): Promise<readonly string[] | null> {
  const row = await globalDb
    .selectFrom('notification_channel_policy')
    .select(['order', 'version'])
    .where('active', '=', true)
    .orderBy('version', 'desc')
    .executeTakeFirst();
  if (!row) return null;
  const order = fromJson<unknown>(row.order);
  return Array.isArray(order) && order.every((c): c is string => typeof c === 'string') ? order : null;
}

/** Reordena os canais elegíveis segundo a política ativa; canais fora da política ficam no fim. */
export function applyChannelPolicy<T extends string>(channels: readonly T[], policyOrder: readonly string[] | null): T[] {
  if (!policyOrder || policyOrder.length === 0) return [...channels];
  const rank = new Map(policyOrder.map((ch, idx) => [ch, idx]));
  return [...channels].sort((a, b) => {
    const ra = rank.get(a) ?? policyOrder.length;
    const rb = rank.get(b) ?? policyOrder.length;
    return ra - rb;
  });
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

/**
 * Substitui placeholders `{var}` e `{{var}}` no modelo publicado pela G20.
 */
export function applyTemplateOverride(
  template: ActiveTemplateOverride,
  fallback: { subject: string; text: string; html: string },
  vars: Readonly<Record<string, string | undefined>>,
): { subject: string; text: string; html: string } {
  const fill = (raw: string): string =>
    raw.replace(/\{\{?\s*([a-zA-Z0-9_]+)\s*\}?\}/g, (_match, key: string) => vars[key] ?? '');

  const subject = template.subject ? fill(template.subject) : fallback.subject;
  const text = fill(template.body);
  return {
    subject,
    text,
    html: `<p>${escapeHtml(text)}</p>`,
  };
}
