import { Redis } from 'ioredis';
import { loadKeys } from '@koovela/platform-config';
import { redisLastUse, redisSnapshotStore } from '@koovela/platform-flags';
import type { SnapshotStore } from './flags/store.ts';
import { s3Client, s3SealWriter, type SealWriter } from './audit/seal-writer.ts';
import { s3ExportStore, type ExportStore } from './audit/export.ts';

/**
 * Dependências do `backoffice` vindas da configuração (spec 004). Sem armazenamento externo
 * configurado, o gravador falha (o selo fica `failed` e o alerta AuditSealMissing dispara).
 */
export function sealWriterFromConfig(): SealWriter {
  const k = loadKeys(['AUDIT_SEAL_ENDPOINT', 'AUDIT_SEAL_BUCKET', 'AUDIT_SEAL_KEY_ID', 'AUDIT_SEAL_SECRET']);
  if (!k.AUDIT_SEAL_ENDPOINT || !k.AUDIT_SEAL_KEY_ID || !k.AUDIT_SEAL_SECRET) {
    return { write: async () => Promise.reject(new Error('armazenamento dos selos não configurado (AUDIT_SEAL_*)')) };
  }
  return s3SealWriter({ endpoint: k.AUDIT_SEAL_ENDPOINT, bucket: String(k.AUDIT_SEAL_BUCKET), accessKeyId: k.AUDIT_SEAL_KEY_ID, secretAccessKey: k.AUDIT_SEAL_SECRET });
}

export const environmentFromConfig = (): string => String(loadKeys(['KOOVELA_ENV']).KOOVELA_ENV);

let redis: Redis | undefined;
/** Redis compartilhado (snapshot das flags). */
export function sharedRedis(): Redis {
  redis ??= new Redis(String(loadKeys(['REDIS_URL']).REDIS_URL), { maxRetriesPerRequest: 2 });
  return redis;
}

export const snapshotStoreFromConfig = (): SnapshotStore => redisSnapshotStore(sharedRedis(), environmentFromConfig());

/** Exportações da trilha no bucket separado dos selos (T046). */
export function exportStoreFromConfig(): ExportStore {
  const k = loadKeys(['AUDIT_SEAL_ENDPOINT', 'AUDIT_EXPORT_BUCKET', 'AUDIT_SEAL_KEY_ID', 'AUDIT_SEAL_SECRET']);
  if (!k.AUDIT_SEAL_ENDPOINT || !k.AUDIT_SEAL_KEY_ID || !k.AUDIT_SEAL_SECRET) {
    const off = async () => Promise.reject(new Error('armazenamento das exportações não configurado (AUDIT_SEAL_*)'));
    return { put: off, get: off };
  }
  const cfg = { endpoint: k.AUDIT_SEAL_ENDPOINT, bucket: String(k.AUDIT_EXPORT_BUCKET), accessKeyId: k.AUDIT_SEAL_KEY_ID, secretAccessKey: k.AUDIT_SEAL_SECRET };
  return s3ExportStore(s3Client(cfg), cfg.bucket);
}

export const maxSyncDaysFromConfig = (): number => Number(loadKeys(['AUDIT_SYNC_QUERY_MAX_DAYS']).AUDIT_SYNC_QUERY_MAX_DAYS);

/** Último uso das flags gravado pela borda (T059). */
export const lastUseFromConfig = () => redisLastUse(sharedRedis(), environmentFromConfig());
