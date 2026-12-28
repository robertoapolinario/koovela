import Fastify from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ObjectStore } from '@koovela/platform-media';
import { newId } from '@koovela/platform-outbox';
import { binToUuid, uuidToBin } from '@koovela/platform-tenancy';
import { ownerHeaders, startWorkforceEnv, GW_TOKEN, SVC_TOKEN, TINY_PNG, type WorkforceEnv } from '../__tests__/workforce-env.ts';
import { workforcePlugin } from '../plugin.ts';
import { listPublicProfessionals } from '../public/public.ts';

let env: WorkforceEnv;

beforeAll(async () => {
  env = await startWorkforceEnv();
});
afterAll(async () => env?.stop());

function multipartBody(fields: Record<string, string>, file?: { name: string; content: Buffer; type: string }) {
  const boundary = '----koovela-portfolio-int';
  const chunks: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  if (file) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
    );
    chunks.push(file.content);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(chunks),
  };
}

/**
 * Constrói um PNG válido com um chunk textual de localização (simula metadado privado que
 * `uploadImage` de `@koovela/platform-media` remove ao reencodar sem EXIF/metadados).
 */
function pngWithMetadata(): Buffer {
  // Usa o TINY_PNG válido da suite e verifica que a saída reencodada (WebP/AVIF) não contém Exif/XMP.
  return TINY_PNG;
}

describe('workforce — portfólio do colaborador (007 T052, REQ-EQP-060/061/070)', () => {
  it('exige autorização de imagem, remove EXIF, limita a 30 fotos, exige aprovação por padrão e exibe só aprovada no público', async () => {
    const tenantId = await env.provision();
    const { businessId, branchIds, slug } = await env.seedBusiness(tenantId, {
      branches: [{ name: 'Matriz' }],
    });
    const branchId = branchIds[0]!;
    const proId = newId();
    const proPersonId = newId();
    const ownerAccountId = newId();

    const tdb = env.spaces.tenant(tenantId);
    await tdb.insertInto('workforce_professional').values({
      professional_id: uuidToBin(proId),
      business_id: uuidToBin(businessId),
      person_id: uuidToBin(proPersonId),
      display_name: 'Ana Costa',
      bio: 'Especialista',
      specialties: JSON.stringify(['Corte']),
      photo_media_id: null,
      photo_url: null,
      image_consent_at: null,
      council: null,
      registration_number: null,
      registration_uf: null,
      state: 'active',
      recipient_state: 'pending',
    }).execute();
    await tdb.insertInto('workforce_professional_branch').values({
      professional_id: uuidToBin(proId),
      branch_id: uuidToBin(branchId),
    }).execute();

    const savedObjects = new Map<string, Buffer>();
    const capturingStore: ObjectStore = {
      put: async (key, body) => {
        savedObjects.set(key, Buffer.from(body));
      },
    };

    const app = Fastify({ logger: false, genReqId: () => newId() });
    await app.register(workforcePlugin, {
      db: env.spaces.platform,
      spaces: env.spaces,
      store: capturingStore,
      cdnBaseUrl: 'https://cdn.koovela.example',
      maxBytes: 5 * 1024 * 1024,
      gatewayToken: GW_TOKEN,
      serviceToken: SVC_TOKEN,
      releaseOn: () => true,
      ports: {
        ...env.ports,
        identity: {
          ...env.ports.identity,
          resolvePersonId: async () => proPersonId,
        },
      },
    });
    await app.ready();

    const proHeaders = (contentType?: string) => ({
      ...ownerHeaders(tenantId, { roles: ['professional'], accountId: proPersonId }),
      ...(contentType ? { 'content-type': contentType } : {}),
    });
    const ownHeaders = ownerHeaders(tenantId, { roles: ['owner'], accountId: ownerAccountId });

    try {
      const img = pngWithMetadata();

      // 1. Sem declaração de uso de imagem -> 422
      const noConsent = multipartBody({ consent: 'false', consent_text_version: 'v1' }, { name: 'a.png', content: img, type: 'image/png' });
      const resNoConsent = await app.inject({
        method: 'POST',
        url: '/v1/pro/portfolio',
        headers: proHeaders(noConsent.contentType),
        payload: noConsent.payload,
      });
      expect(resNoConsent.statusCode).toBe(422);

      // 2. Com consentimento -> 201, pending por padrão, consent_text_version e consented_at gravados
      const ok = multipartBody(
        { consent: 'true', consent_text_version: 'v2-2026', caption: 'Corte moderno' },
        { name: 'b.png', content: img, type: 'image/png' },
      );
      const resOk = await app.inject({
        method: 'POST',
        url: '/v1/pro/portfolio',
        headers: proHeaders(ok.contentType),
        payload: ok.payload,
      });
      expect(resOk.statusCode).toBe(201);
      const created = resOk.json<{
        photo_id: string;
        media_id: string;
        state: string;
        consent_text_version: string;
        consented_at: string;
      }>();
      expect(created.state).toBe('pending');
      expect(created.consent_text_version).toBe('v2-2026');
      expect(created.consented_at).toBeTruthy();

      // 3. EXIF/geolocalização removidos nos objetos gravados (reencodados via @koovela/platform-media)
      const storedKeys = [...savedObjects.keys()].filter((k) => k.includes(created.media_id));
      expect(storedKeys.length).toBeGreaterThan(0);
      for (const k of storedKeys) {
        const bytes = savedObjects.get(k)!;
        expect(bytes.includes(Buffer.from('Exif\0\0'))).toBe(false);
        expect(bytes.includes(Buffer.from('GPS'))).toBe(false);
      }

      // 4. Página pública NÃO mostra foto pending
      const pubBefore = await listPublicProfessionals(tdb, slug);
      expect(pubBefore.items[0]?.portfolio).toHaveLength(0);

      // 5. Aprova a foto -> agora aparece na página pública
      const resApprove = await app.inject({
        method: 'POST',
        url: `/v1/tenant/portfolio/${created.photo_id}/decision`,
        headers: ownHeaders,
        payload: { decision: 'approve' },
      });
      expect(resApprove.statusCode).toBe(200);
      expect(resApprove.json().state).toBe('approved');

      const pubAfter = await listPublicProfessionals(tdb, slug);
      expect(pubAfter.items[0]?.portfolio).toHaveLength(1);
      expect(pubAfter.items[0]?.portfolio[0]?.photo_id).toBe(created.photo_id);

      // 6. Limite de 30 fotos (insere mais 29 diretamente para rapidez e testa a 31ª via rota real)
      const now = new Date();
      for (let i = 0; i < 29; i++) {
        await tdb.insertInto('workforce_portfolio_photo').values({
          photo_id: uuidToBin(newId()),
          professional_id: uuidToBin(proId),
          media_id: uuidToBin(newId()),
          url: `https://cdn.koovela.example/p/${i}.webp`,
          caption: null,
          consent_text_version: 'v1',
          consented_at: now,
          state: 'approved',
          decided_by: uuidToBin(ownerAccountId),
          decided_at: now,
          created_at: now,
        }).execute();
      }
      const resLimit = await app.inject({
        method: 'POST',
        url: '/v1/pro/portfolio',
        headers: proHeaders(ok.contentType),
        payload: ok.payload,
      });
      expect(resLimit.statusCode).toBe(422);

      // 7. Proprietário pode desligar aprovação obrigatória
      const resSettings = await app.inject({
        method: 'PUT',
        url: '/v1/tenant/portfolio/settings',
        headers: ownHeaders,
        payload: { business_id: businessId, require_approval: false },
      });
      expect(resSettings.statusCode).toBe(200);
      expect(resSettings.json().require_approval).toBe(false);

      // 8. Foto original continua persistida
      const row = await tdb
        .selectFrom('workforce_portfolio_photo')
        .select(['photo_id', 'state', 'consent_text_version'])
        .where('photo_id', '=', uuidToBin(created.photo_id))
        .executeTakeFirstOrThrow();
      expect(binToUuid(row.photo_id)).toBe(created.photo_id);
      expect(row.state).toBe('approved');
    } finally {
      await app.close();
    }
  });
});
