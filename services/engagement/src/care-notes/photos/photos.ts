import { stripImageMetadata } from '@koovela/platform-media';
import { sealBytesWithDek } from '../crypto.ts';

/** Limite de fotos por anotação e tamanho máximo por foto (spec 020 US2, T018). */
export const MAX_CARE_NOTE_PHOTOS = 5;
export const MAX_CARE_NOTE_PHOTO_BYTES = 5 * 1024 * 1024;
/** Corpo JSON com a foto em base64 (4/3 do tamanho) e folga para o resto. */
export const CARE_NOTE_PHOTO_BODY_LIMIT = Math.ceil((MAX_CARE_NOTE_PHOTO_BYTES * 4) / 3) + 1024;
export const PHOTO_AAD = 'engagement_care_note_photo.cipher_bytes';

export interface SanitizedEncryptedPhoto {
  readonly contentType: string;
  readonly cipherBytes: Buffer;
}

/**
 * Remove TODOS os metadados (EXIF, GPS, XMP, IPTC) e cifra os bytes da foto com a DEK do registro
 * antes de persistir (spec 020 US2, T016/T018; REQ-ANO-012/052).
 */
export async function sanitizeAndEncryptPhoto(rawBytes: Buffer, dek: Buffer): Promise<SanitizedEncryptedPhoto> {
  const clean = await stripImageMetadata(rawBytes, MAX_CARE_NOTE_PHOTO_BYTES);
  const cipherBytes = sealBytesWithDek(dek, clean.body, PHOTO_AAD);
  return { contentType: clean.contentType, cipherBytes };
}
