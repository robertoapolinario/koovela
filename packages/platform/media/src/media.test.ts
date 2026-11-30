import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { transformImage, WIDTHS } from './transform.ts';
import { uploadImage, type ObjectStore } from './upload.ts';

// T009 — limite de tamanho, AVIF e WebP em 3 larguras, gravação no armazenamento com URL do CDN e
// nenhum metadado (EXIF, GPS) na imagem servida (REQ-NEG-056; regra de dados pessoais da spec 005).
async function photoWithGps(): Promise<Buffer> {
  return sharp({ create: { width: 1600, height: 1000, channels: 3, background: { r: 200, g: 120, b: 90 } } })
    .jpeg()
    .withExif({ IFD0: { Make: 'Celular', Model: 'Teste' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '23/1 33/1 0/1', GPSLongitudeRef: 'W', GPSLongitude: '46/1 39/1 0/1' } })
    .toBuffer();
}

describe('mídia', () => {
  it('a foto de teste tem localização; a servida não tem nenhum metadado', async () => {
    const input = await photoWithGps();
    expect((await sharp(input).metadata()).exif).toBeDefined();
    const out = await transformImage(input, 5_000_000);
    expect(out.map((v) => `${v.width}.${v.format}`).sort()).toEqual(WIDTHS.flatMap((w) => [`${w}.avif`, `${w}.webp`]).sort());
    for (const v of out) {
      const m = await sharp(v.body).metadata();
      expect(m.exif).toBeUndefined();
      expect(m.xmp).toBeUndefined();
      expect(m.iptc).toBeUndefined();
      expect(m.width).toBeLessThanOrEqual(v.width);
    }
  });

  it('recusa arquivo grande demais e tipo não aceito', async () => {
    const input = await photoWithGps();
    await expect(transformImage(input, 100)).rejects.toMatchObject({ code: 'media.too_large', status: 413 });
    await expect(transformImage(Buffer.from('não é imagem'), 5_000_000)).rejects.toMatchObject({ code: 'media.unsupported_type', status: 415 });
  });

  it('grava cada variante com o tenant no caminho e devolve as URLs do CDN', async () => {
    const put: { key: string; type: string }[] = [];
    const store: ObjectStore = { put: async (key, _b, type) => void put.push({ key, type }) };
    const r = await uploadImage({ store, cdnBaseUrl: 'https://cdn.koovela.com', maxBytes: 5_000_000 }, { tenantId: 'tenant-a', mediaId: 'm1', body: await photoWithGps() });
    expect(put).toHaveLength(6);
    expect(put.every((p) => p.key.startsWith('t/tenant-a/media/m1/'))).toBe(true);
    expect(r.urls.webp[768]).toBe('https://cdn.koovela.com/t/tenant-a/media/m1/768.webp');
  });
});
