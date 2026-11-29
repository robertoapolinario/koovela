import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';

/**
 * Gravação do selo diário fora do banco e fora da OCI (spec 004, T026; REQ-AUD-012; data-model.md
 * `backoffice_audit_seal.external_uri`). Em produção, Cloudflare R2 com **bucket lock** de 5 anos
 * (regra do bucket, configurada em `infra/tofu`; ver `docs/ops/decisions/r2-bucket-lock.md`); em dev e
 * nos testes, o versitygw com object lock. O gravador só faz `PutObject`: a imutabilidade é do bucket.
 */
export interface SealWriter {
  /** Grava o objeto e devolve a URI externa (`s3://bucket/chave`). */
  write(key: string, body: string): Promise<string>;
}

export interface S3Config {
  readonly endpoint: string;
  readonly bucket: string;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly region?: string;
}

export function s3Client(cfg: S3Config): S3Client {
  return new S3Client({ endpoint: cfg.endpoint, region: cfg.region ?? 'auto', forcePathStyle: true, credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } });
}

export function s3SealWriter(cfg: S3Config, client = s3Client(cfg)): SealWriter {
  return {
    async write(key, body) {
      await client.send(new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: 'application/json' }));
      return `s3://${cfg.bucket}/${key}`;
    },
  };
}
