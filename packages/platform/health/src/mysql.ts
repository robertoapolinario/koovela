import { createConnection } from 'mysql2/promise';
import type { Probe } from './health.ts';

/**
 * Sonda de prontidão do MySQL (REQ-FND-021): só abre e fecha uma conexão com `SELECT 1`.
 * Fica na plataforma porque o código de domínio não monta conexão com o banco (REQ-TEN-040).
 */
export function mysqlProbe(cfg: {
  host: string;
  port: number;
  user: string;
  password: string;
  ssl?: boolean | { rejectUnauthorized?: boolean };
}): Probe {
  const { ssl, ...rest } = cfg;
  const tls = ssl === true ? { rejectUnauthorized: false } : ssl ? ssl : undefined;
  return {
    name: 'mysql',
    required: true,
    check: async () => {
      const c = await createConnection({ ...rest, ...(tls ? { ssl: tls } : {}), connectTimeout: 1500 });
      try {
        await c.query('SELECT 1');
      } finally {
        await c.end();
      }
    },
  };
}
