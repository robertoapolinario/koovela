#!/usr/bin/env node
import { loadKeys } from '@koovela/platform-config';
import { maintainOccupancyPartitions } from './partitions.ts';
import { db } from './runner.ts';

/**
 * Tarefa mensal de manutenção de partições de `scheduling_occupancy_cell` (spec 008, T055).
 * Usa exclusivamente a credencial do migrador (`MYSQL_MIGRATOR_USER`), sem ampliar privilégio
 * do usuário de serviço `svc_scheduling`.
 */
const cfg = loadKeys(['MYSQL_HOST', 'MYSQL_PORT', 'MYSQL_MIGRATOR_USER', 'MYSQL_MIGRATOR_PASSWORD']);
const access = {
  host: cfg.MYSQL_HOST,
  port: cfg.MYSQL_PORT,
  user: cfg.MYSQL_MIGRATOR_USER ?? 'root',
  password: cfg.MYSQL_MIGRATOR_PASSWORD ?? '',
};

const admin = db(access);
let failed = false;
try {
  const reports = await maintainOccupancyPartitions(admin);
  for (const r of reports) {
    if (r.created.length > 0 || r.dropped.length > 0) {
      console.log(`[${r.schema}] criadas: ${r.created.join(', ') || 'nenhuma'} | removidas: ${r.dropped.join(', ') || 'nenhuma'}`);
    }
  }
  console.log(`partições verificadas em ${reports.length} schema(s) de tenant`);
} catch (e) {
  failed = true;
  console.error(`falhou: ${e instanceof Error ? e.message : String(e)}`);
} finally {
  await admin.destroy();
}
process.exit(failed ? 1 : 0);
