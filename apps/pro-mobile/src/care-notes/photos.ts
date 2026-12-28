import type { CreateCareNotePhotoUploadBodyContentType } from '@koovela/sdk/care-notes';
import * as ImagePicker from 'expo-image-picker';

export const MAX_PHOTOS = 5;
const MAX_BYTES = 5 * 1024 * 1024;
/** Com qualidade menor que 1, o seletor entrega JPEG e a foto da câmera cabe em 5 MB. */
const QUALITY = 0.5;

/** Foto escolhida; só sobe ao salvar a anotação, e `photoId` guarda a que já subiu. */
export interface PendingPhoto {
  readonly key: string;
  readonly base64: string;
  readonly contentType: CreateCareNotePhotoUploadBodyContentType;
  readonly photoId?: string | undefined;
}

const contentTypeOf = (mime: string | undefined): PendingPhoto['contentType'] => (mime === 'image/png' || mime === 'image/webp' ? mime : 'image/jpeg');

/** Abre a galeria. `rejected` avisa quando alguma foto passou de 5 MB ou veio sem conteúdo. */
export async function pickPhotos(room: number): Promise<{ readonly photos: readonly PendingPhoto[]; readonly rejected: boolean }> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsMultipleSelection: true, selectionLimit: room, quality: QUALITY, base64: true, exif: false });
  if (r.canceled) return { photos: [], rejected: false };
  const assets = r.assets.slice(0, room);
  const photos = assets.flatMap((a) =>
    a.base64 && (a.base64.length * 3) / 4 <= MAX_BYTES ? [{ key: a.assetId ?? a.uri, base64: a.base64, contentType: contentTypeOf(a.mimeType) }] : [],
  );
  return { photos, rejected: photos.length < assets.length };
}
