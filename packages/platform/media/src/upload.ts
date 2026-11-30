import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { transformImage, type Format } from './transform.ts';

/**
 * Envio ao armazenamento público (Cloudflare R2; em dev, o versitygw) com URL em `cdn.koovela.com`
 * (spec 005, REQ-NEG-056). Chave com o tenant como prefixo (CONST II): `t/<tenant>/media/<id>/<largura>.<formato>`.
 */
export interface ObjectStore {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
}

export interface UploadedMedia {
  readonly media_id: string;
  readonly urls: Readonly<Record<Format, Readonly<Record<number, string>>>>;
}

export function s3Store(cfg: { readonly endpoint?: string | undefined; readonly bucket: string; readonly accessKeyId?: string | undefined; readonly secretAccessKey?: string | undefined }): ObjectStore {
  const client = new S3Client({
    region: 'auto',
    forcePathStyle: true,
    ...(cfg.endpoint ? { endpoint: cfg.endpoint } : {}),
    ...(cfg.accessKeyId && cfg.secretAccessKey ? { credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey } } : {}),
  });
  return {
    async put(key, body, contentType) {
      await client.send(new PutObjectCommand({ Bucket: cfg.bucket, Key: key, Body: body, ContentType: contentType, CacheControl: 'public, max-age=31536000, immutable' }));
    },
  };
}

export const mediaKey = (tenantId: string, mediaId: string, width: number, format: Format) => `t/${tenantId}/media/${mediaId}/${width}.${format}`;

export async function uploadImage(deps: { readonly store: ObjectStore; readonly cdnBaseUrl: string; readonly maxBytes: number }, input: { readonly tenantId: string; readonly mediaId: string; readonly body: Buffer }): Promise<UploadedMedia> {
  const variants = await transformImage(input.body, deps.maxBytes);
  const urls: Record<Format, Record<number, string>> = { avif: {}, webp: {} };
  for (const v of variants) {
    const key = mediaKey(input.tenantId, input.mediaId, v.width, v.format);
    await deps.store.put(key, v.body, `image/${v.format}`);
    urls[v.format][v.width] = `${deps.cdnBaseUrl.replace(/\/$/, '')}/${key}`;
  }
  return { media_id: input.mediaId, urls };
}
