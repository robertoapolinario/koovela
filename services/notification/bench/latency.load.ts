/**
 * Tempo até o aviso sair (T018; REQ-NOT-072, SC-002), no envio de verdade: do commit do agendamento na 009
 * até o provedor aceitar a mensagem, com outbox, RabbitMQ, `core` e `workers` rodando.
 * - confirmação: p95 até 60 s depois do commit;
 * - lembrete: p95 até 120 s depois do horário programado.
 *
 * Rode com o ambiente local no ar e um tenant sintético (`pnpm koovela tenant seed --count 1`):
 *   docker compose -f infra/compose/dev.yml exec workers node services/notification/bench/latency.load.ts [agendamentos]
 *
 * Aviso que não saiu conta como falha, não como tempo ausente.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { sql } from 'kysely';
import { domainDbCredentials, loadKeys } from '@koovela/platform-config';
import { db } from '@koovela/migrations';
import { createEnvelope, newId } from '@koovela/platform-outbox';
import { schemaNameFor, uuidToBin } from '@koovela/platform-tenancy';
import { generateTenants } from '@koovela/testing-tenants';

const COUNT = Number(process.argv[2] ?? 60);
const TARGET_MS = { confirmation: 60_000, reminder: 120_000 } as const;
const HOUR = 3_600_000;

const cfg = loadKeys(['KOOVELA_ENV', 'MYSQL_HOST', 'MYSQL_PORT', 'CORE_URL', 'IDENTITY_SERVICE_TOKEN']);
if (cfg.KOOVELA_ENV !== 'local' && cfg.KOOVELA_ENV !== 'test') {
  console.error('a medição grava agendamentos sintéticos: só roda em local e teste');
  process.exit(1);
}
const [tenant] = generateTenants(1);
if (!tenant) throw new Error('sem tenant sintético');
const tenantId = tenant.tenant_id;
const connection = (domain: string) => db({ host: cfg.MYSQL_HOST, port: cfg.MYSQL_PORT, ...domainDbCredentials(domain) }, schemaNameFor(tenantId));
const scheduling = connection('scheduling');
const notification = connection('notification');

async function consumer(n: number): Promise<string> {
  const res = await fetch(`${cfg.CORE_URL}/v1/internal/identity/consumers/pre-register`, {
    method: 'POST',
    headers: { authorization: `Bearer ${cfg.IDENTITY_SERVICE_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'Consumidor Sintético', phone: `+55119${String(80_000_000 + n)}`, tenant_id: tenantId }),
  });
  if (!res.ok) throw new Error(`identity respondeu ${res.status}`);
  return ((await res.json()) as { consumer_id: string }).consumer_id;
}

/** Grava o agendamento confirmado e o evento na mesma transação, como a 009. */
async function book(consumerId: string, start: Date): Promise<string> {
  const [appointmentId, businessId, branchId, professionalId, itemId] = [newId(), newId(), newId(), newId(), newId()] as const;
  const end = new Date(start.getTime() + HOUR);
  const env = createEnvelope({
    event_type: 'scheduling.appointment.confirmed.v1',
    tenant_id: tenantId,
    actor: { type: 'system', id: newId() },
    correlation_id: newId(),
    data: {
      appointment_id: appointmentId, business_id: businessId, branch_id: branchId, consumer_id: consumerId, professional_id: professionalId, item_kind: 'service', item_id: itemId,
      from_state: 'RASCUNHO', to_state: 'CONFIRMADO', start_at: start.toISOString(), end_at: end.toISOString(), timezone: 'America/Sao_Paulo', origin: 'link',
      rescheduled_from_id: null, recorded_offline: false, reason_code: null,
    },
  });
  await scheduling.transaction().execute(async (trx) => {
    await sql`
      INSERT INTO scheduling_appointment
        (appointment_id, business_id, branch_id, consumer_id, professional_id, item_kind, item_id, start_at, end_at, timezone, state, origin, channel, price_snapshot_cents, frozen, created_by)
      VALUES (${uuidToBin(appointmentId)}, ${uuidToBin(businessId)}, ${uuidToBin(branchId)}, ${uuidToBin(consumerId)}, ${uuidToBin(professionalId)}, 'service', ${uuidToBin(itemId)},
              ${start}, ${end}, 'America/Sao_Paulo', 'CONFIRMADO', 'link', 'consumer_web', 0, '{}', ${uuidToBin(consumerId)})
    `.execute(trx);
    await sql`
      INSERT INTO scheduling_outbox (event_id, event_type, exchange, payload, headers)
      VALUES (${env.event_id}, ${env.event_type}, 'scheduling.events', ${JSON.stringify(env)}, ${JSON.stringify({ 'x-tenant-id': tenantId })})
    `.execute(trx);
  });
  return appointmentId;
}

/** Quando o provedor aceitou o primeiro envio de cada aviso. */
async function acceptedAt(typeCode: string, ids: readonly string[]): Promise<Map<string, number>> {
  const { rows } = await sql<{ id: string; at: Date }>`
    SELECT LOWER(HEX(m.appointment_id)) AS id, MIN(d.created_at) AS at
      FROM notification_message m JOIN notification_delivery d ON d.message_id = m.id AND d.state = 'sent'
     WHERE m.type_code = ${typeCode} AND m.appointment_id IN (${sql.join(ids.map((i) => uuidToBin(i)))})
     GROUP BY m.appointment_id
  `.execute(notification);
  return new Map(rows.map((r) => [r.id, r.at.getTime()]));
}
const key = (id: string): string => id.replaceAll('-', '');

function summary(kind: keyof typeof TARGET_MS, reference: ReadonlyMap<string, number>, accepted: ReadonlyMap<string, number>) {
  const ms = [...reference].map(([id, from]) => (accepted.has(key(id)) ? (accepted.get(key(id)) as number) - from : Number.POSITIVE_INFINITY)).sort((a, b) => a - b);
  const p = (q: number) => ms[Math.max(0, Math.ceil(q * ms.length) - 1)] ?? Number.POSITIVE_INFINITY;
  const missing = ms.filter((v) => !Number.isFinite(v)).length;
  return { kind, sent: ms.length - missing, missing, p50_ms: p(0.5), p95_ms: p(0.95), max_ms: p(1), target_p95_ms: TARGET_MS[kind], passed: ms.length > 0 && missing === 0 && p(0.95) <= TARGET_MS[kind] };
}

try {
  const consumers: string[] = [];
  for (let n = 0; n < COUNT; n += 1) consumers.push(await consumer(n));
  const committed = new Map<string, number>();
  const due = new Map<string, number>();
  for (const [n, consumerId] of consumers.entries()) {
    // O lembrete de 2 h vence espalhado entre 20 e 60 s a partir de agora; o de 24 h já passou e não é criado.
    const start = new Date(Date.now() + 2 * HOUR + 20_000 + (n * 40_000) / COUNT);
    const id = await book(consumerId, start);
    committed.set(id, Date.now());
    due.set(id, start.getTime() - 2 * HOUR);
  }
  const ids = [...committed.keys()];
  const deadline = Math.max(...due.values()) + TARGET_MS.reminder + 10_000;
  let [confirmed, reminded] = [new Map<string, number>(), new Map<string, number>()];
  while (Date.now() < deadline && (confirmed.size < COUNT || reminded.size < COUNT)) {
    await sleep(1000);
    [confirmed, reminded] = await Promise.all([acceptedAt('appointment_confirmed', ids), acceptedAt('appointment_reminder', ids)]);
  }
  const results = [summary('confirmation', committed, confirmed), summary('reminder', due, reminded)];
  console.log(JSON.stringify({ benchmark: 'notification.latency', appointments: COUNT, results }, null, 2));
  if (results.some((r) => !r.passed)) process.exitCode = 1;
} finally {
  await Promise.all([scheduling.destroy(), notification.destroy()]);
}
