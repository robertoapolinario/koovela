import { useRef, useState } from 'react';
import { t } from '@koovela/i18n';
import type { CreateCareNotePhotoUploadBodyContentType } from '@koovela/sdk/care-notes';
import { Alert, Button } from '@koovela/ui-web';

export const MAX_PHOTOS = 5;
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];

/** Foto escolhida; só sobe ao salvar a anotação, e `photoId` guarda a que já subiu. */
export interface PendingPhoto {
  readonly key: string;
  readonly base64: string;
  readonly contentType: CreateCareNotePhotoUploadBodyContentType;
  readonly photoId?: string | undefined;
}

const readBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error ?? new Error('read'));
    reader.readAsDataURL(file);
  });

export interface PhotoPickerProps {
  readonly photos: readonly PendingPhoto[];
  readonly disabled: boolean;
  readonly onChange: (photos: readonly PendingPhoto[]) => void;
}

/** "Adicionar foto · 0 de 5 fotos" (Figma 213:1942; REQ-ANO-011). */
export function PhotoPicker({ photos, disabled, onChange }: PhotoPickerProps) {
  const input = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState(false);

  async function add(files: readonly File[]) {
    const room = files.slice(0, MAX_PHOTOS - photos.length);
    const valid = room.filter((f) => TYPES.includes(f.type) && f.size > 0 && f.size <= MAX_BYTES);
    setRejected(valid.length < room.length);
    const read = await Promise.all(
      valid.map(async (f) => ({ key: crypto.randomUUID(), base64: await readBase64(f), contentType: f.type as CreateCareNotePhotoUploadBodyContentType })),
    ).catch(() => []);
    if (read.length < valid.length) setRejected(true);
    onChange([...photos, ...read]);
  }

  return (
    <div className="kv-stack">
      <div className="kv-row">
        <Button type="button" variant="secondary" disabled={disabled || photos.length >= MAX_PHOTOS} onClick={() => input.current?.click()} data-testid="kd2-photo-add">
          {t('care_notes.photo_add')}
        </Button>
        <span className="kv-muted" data-testid="kd2-photo-count">
          {t('care_notes.photo_count', { n: photos.length })}
        </span>
        <input
          ref={input}
          type="file"
          hidden
          multiple
          accept={TYPES.join(',')}
          aria-label={t('care_notes.photo_add')}
          data-testid="kd2-photo-input"
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            void add(files);
          }}
        />
      </div>
      {photos.map((p, i) => (
        <div key={p.key} className="kv-row">
          <Button type="button" variant="ghost" disabled={disabled || Boolean(p.photoId)} onClick={() => onChange(photos.filter((x) => x.key !== p.key))}>
            {t('care_notes.photo_remove', { n: i + 1 })}
          </Button>
        </div>
      ))}
      <p className="kv-muted">{t('care_notes.photos_hint')}</p>
      {rejected ? <Alert tone="error" title={t('care_notes.photo_too_big')} /> : null}
    </div>
  );
}
