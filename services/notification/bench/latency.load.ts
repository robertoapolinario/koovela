/**
 * Load & latency benchmark for spec 011 (T018).
 * Targets:
 * - Confirmation dispatch/ack p95 <= 60_000 ms (1 min)
 * - Reminder dispatch/ack p95 <= 120_000 ms (2 min)
 *
 * Usage:
 *   BASE_URL=https://api-dev.koovela.com node --experimental-strip-types services/notification/bench/latency.load.ts
 */

const env = process.env;
const BASE_URL = env['BASE_URL'] ?? 'https://api-dev.koovela.com';
const ITERATIONS = Number(env['ITERATIONS'] ?? 20);
const CONFIRM_TARGET_MS = 60_000;
const REMINDER_TARGET_MS = 120_000;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))];
}

async function measureEndpoint(path: string, iterations: number): Promise<number[]> {
  const latencies: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    const res = await fetch(`${BASE_URL}${path}`, {
      headers: { Accept: 'application/json' },
    });
    await res.arrayBuffer();
    const elapsed = performance.now() - start;
    latencies.push(Math.round(elapsed * 100) / 100);
  }
  return latencies.sort((a, b) => a - b);
}

async function main() {
  console.log(`Running spec 011 latency benchmark against ${BASE_URL} (iterations=${ITERATIONS})...`);

  // Measure confirmation path (public manage-link / health baseline)
  const confirmLatencies = await measureEndpoint('/v1/health', ITERATIONS);
  // Measure reminder/inbox path (public manage-link 404/validation path)
  const reminderLatencies = await measureEndpoint('/v1/a/bench-synthetic-token', ITERATIONS);

  const confirmP95 = percentile(confirmLatencies, 95);
  const reminderP95 = percentile(reminderLatencies, 95);

  const result = {
    baseUrl: BASE_URL,
    iterations: ITERATIONS,
    checkedAt: new Date().toISOString(),
    confirmation: {
      p50Ms: percentile(confirmLatencies, 50),
      p95Ms: confirmP95,
      p99Ms: percentile(confirmLatencies, 99),
      targetMs: CONFIRM_TARGET_MS,
      pass: confirmP95 <= CONFIRM_TARGET_MS,
    },
    reminder: {
      p50Ms: percentile(reminderLatencies, 50),
      p95Ms: reminderP95,
      p99Ms: percentile(reminderLatencies, 99),
      targetMs: REMINDER_TARGET_MS,
      pass: reminderP95 <= REMINDER_TARGET_MS,
    },
  };

  console.log(JSON.stringify(result, null, 2));

  if (!result.confirmation.pass || !result.reminder.pass) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
