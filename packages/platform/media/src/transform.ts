import sharp from 'sharp';
import { AppError } from '@koovela/platform-errors';

/**
 * Conversão das imagens enviadas pelo painel (spec 005, research R5; REQ-NEG-056): orientação aplicada
 * e TODOS os metadados removidos (EXIF, GPS, XMP, IPTC: o `sharp` só os mantém com `withMetadata`/
 * `keepMetadata`, que nunca são chamados), AVIF e WebP em 3 larguras. O original não é guardado.
 */
export const WIDTHS = [320, 768, 1280] as const;
export const ACCEPTED = ['jpeg', 'png', 'webp'] as const;
export type Format = 'avif' | 'webp';

export interface Variant {
  readonly width: number;
  readonly format: Format;
  readonly body: Buffer;
}

export async function transformImage(input: Buffer, maxBytes: number): Promise<Variant[]> {
  if (input.length === 0 || input.length > maxBytes) throw new AppError('media.too_large', 413, { vars: { max_bytes: maxBytes } });
  const meta = await sharp(input, { failOn: 'error' })
    .metadata()
    .catch(() => undefined);
  if (!meta?.format || !(ACCEPTED as readonly string[]).includes(meta.format)) throw new AppError('media.unsupported_type', 415);
  const out: Variant[] = [];
  for (const width of WIDTHS) {
    const base = sharp(input, { failOn: 'error' }).rotate().resize({ width, withoutEnlargement: true });
    out.push({ width, format: 'avif', body: await base.clone().avif({ quality: 55 }).toBuffer() });
    out.push({ width, format: 'webp', body: await base.clone().webp({ quality: 75 }).toBuffer() });
  }
  return out;
}

/**
 * Remove TODOS os metadados (EXIF, GPS, XMP, IPTC) preservando a imagem em um formato seguro
 * para ser cifrada no servidor antes do armazenamento (spec 020 US2, T018).
 */
export async function stripImageMetadata(input: Buffer, maxBytes: number): Promise<{ body: Buffer; contentType: string }> {
  if (input.length === 0 || input.length > maxBytes) throw new AppError('media.too_large', 413, { vars: { max_bytes: maxBytes } });
  const meta = await sharp(input, { failOn: 'error' })
    .metadata()
    .catch(() => undefined);
  if (!meta?.format || !(ACCEPTED as readonly string[]).includes(meta.format)) throw new AppError('media.unsupported_type', 415);
  const pipeline = sharp(input, { failOn: 'error' }).rotate();
  if (meta.format === 'png') {
    return { body: await pipeline.png().toBuffer(), contentType: 'image/png' };
  }
  if (meta.format === 'webp') {
    return { body: await pipeline.webp({ quality: 85 }).toBuffer(), contentType: 'image/webp' };
  }
  return { body: await pipeline.jpeg({ quality: 85 }).toBuffer(), contentType: 'image/jpeg' };
}
