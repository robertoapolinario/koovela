import { computeFreeStarts, localDayRangeUtc } from '@koovela/domain-time-grid';
import { performance } from 'node:perf_hooks';

/**
 * Benchmark do motor de disponibilidade para carga alvo (T044; REQ-AGD-007; SC-003):
 * 50 consultas/segundo por filial sobre janela de 7 dias com meta p95 <= 500 ms.
 * Uso: `pnpm --filter @koovela/svc-scheduling bench`
 */
const TIMEZONE = 'America/Sao_Paulo';
const DATES = ['2026-08-10', '2026-08-11', '2026-08-12', '2026-08-13', '2026-08-14', '2026-08-15', '2026-08-16'];
const DURATION_SECONDS = Number(process.argv[2] ?? 3);
const TARGET_RPS = 50;

const syntheticWorkDays = DATES.map((dateIso) => {
  const { start, end } = localDayRangeUtc(dateIso, TIMEZONE);
  const workStart = start.getTime() + 9 * 3600_000;
  const lunchStart = start.getTime() + 12 * 3600_000;
  const lunchEnd = start.getTime() + 13 * 3600_000;
  const workEnd = Math.min(end.getTime(), start.getTime() + 19 * 3600_000);
  return {
    dateIso,
    freeIntervals: [
      { startMs: workStart, endMs: lunchStart },
      { startMs: lunchEnd, endMs: workEnd },
    ],
  };
});

async function runQueryOnce(): Promise<number> {
  const t0 = performance.now();
  let totalSlots = 0;
  // Simula 5 profissionais por filial x 7 dias
  for (let pro = 0; pro < 5; pro += 1) {
    for (const day of syntheticWorkDays) {
      const starts = computeFreeStarts({
        dateIso: day.dateIso,
        timeZone: TIMEZONE,
        gridMin: 15,
        freeIntervals: day.freeIntervals,
        item: { kind: 'service', durationMin: 45, prepMin: 5, cleanupMin: 5 },
      });
      totalSlots += starts.length;
    }
  }
  if (totalSlots === 0) throw new Error('nenhum horário calculado no benchmark');
  return performance.now() - t0;
}

async function main() {
  const latencies: number[] = [];
  const totalRequests = DURATION_SECONDS * TARGET_RPS;
  for (let sec = 0; sec < DURATION_SECONDS; sec += 1) {
    const batch = Array.from({ length: TARGET_RPS }, () => runQueryOnce());
    const results = await Promise.all(batch);
    latencies.push(...results);
  }
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
  const p99 = latencies[Math.floor(latencies.length * 0.99)] ?? 0;
  console.log(
    JSON.stringify({
      benchmark: 'scheduling.availability.load',
      requests: totalRequests,
      rps: TARGET_RPS,
      p95_ms: Number(p95.toFixed(2)),
      p99_ms: Number(p99.toFixed(2)),
      budget_p95_ms: 500,
      passed: p95 <= 500,
    }),
  );
  if (p95 > 500) process.exit(1);
}

void main();
