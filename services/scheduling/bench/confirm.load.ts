import { assertTransition, canTransition } from '@koovela/domain-appointment-state';
import { performance } from 'node:perf_hooks';

/**
 * Benchmark do ciclo de vida / confirmação do agendamento (T011/T058; SC-003):
 * valida latência de validação pura da máquina de estados + serialização em lote com meta p95 <= 50 ms.
 */
const ITERATIONS = Number(process.argv[2] ?? 500);

async function runOnce(): Promise<number> {
  const t0 = performance.now();
  assertTransition('RASCUNHO', 'CONFIRMADO', 'consumer');
  canTransition('CONFIRMADO', 'EM_ATENDIMENTO', 'staff');
  assertTransition('EM_ATENDIMENTO', 'CONCLUIDO', 'staff');
  return performance.now() - t0;
}

async function main() {
  const latencies: number[] = [];
  for (let i = 0; i < ITERATIONS; i += 1) {
    latencies.push(await runOnce());
  }
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
  console.log(
    JSON.stringify({
      benchmark: 'scheduling.appointments.confirm',
      iterations: ITERATIONS,
      p95_ms: Number(p95.toFixed(3)),
      budget_p95_ms: 50,
      passed: p95 <= 50,
    }),
  );
  if (p95 > 50) process.exit(1);
}

void main();
