import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, ROLES_HEADER, TENANT_HEADER } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import { catalogPlugin } from '../plugin.ts';
import type { CatalogSpaces } from '../tenant-db.ts';

// T051 — flag de liberação `catalog.enabled` ligada e desligada nas superfícies do tenant e públicas (REQ-FLG-013).
(globalThis as { describe?: typeof describe }).describe ??= describe;

const GW = 'g'.repeat(40);
const T = '0190f0a1-0000-7000-8000-00000000000a';
const BZ = '0190f0a1-0000-7000-8000-0000000000b1';

const fakeSpaces = (): CatalogSpaces => {
  const chain = {
    selectAll: () => chain,
    select: () => chain,
    where: () => chain,
    orderBy: () => chain,
    execute: async () => [],
    executeTakeFirst: async () => ({
      business_id: Buffer.from(BZ.replaceAll('-', ''), 'hex'),
      slug: 'studio-bela',
      vertical_code: 'nails',
      price_display: 'public',
      state: 'published',
    }),
  };
  const db = { selectFrom: () => chain };
  return { platform: db as never, tenant: () => db as never, destroy: async () => undefined };
};

withFlag('catalog.enabled', [true, false], (on, flags) => {
  async function app() {
    const a = Fastify({ genReqId: () => newId() });
    await a.register(catalogPlugin, {
      db: fakeSpaces().platform,
      spaces: fakeSpaces(),
      gatewayToken: GW,
      serviceToken: 's'.repeat(40),
      cache: false,
      releaseOn: () => Boolean(flags['catalog.enabled']),
    });
    return a;
  }

  it(on ? 'com catalog.enabled ligada → rotas do tenant e vitrine respondem 200' : 'com catalog.enabled desligada → rotas respondem 404', async () => {
    const a = await app();
    const staff = await a.inject({
      method: 'GET',
      url: '/v1/tenant/catalog/services',
      headers: {
        [GATEWAY_TOKEN_HEADER]: GW,
        [ACTOR_HEADER]: encodeActor({ kind: 'staff', subject_id: newId(), session_id: newId(), auth_time: 0, tenant_id: T }),
        [TENANT_HEADER]: T,
        [ROLES_HEADER]: 'owner',
      },
    });
    expect(staff.statusCode).toBe(on ? 200 : 404);

    const pub = await a.inject({
      method: 'GET',
      url: '/v1/public/studio-bela/catalog',
      headers: { [GATEWAY_TOKEN_HEADER]: GW, [TENANT_HEADER]: T },
    });
    expect(pub.statusCode).toBe(on ? 200 : 404);
    await a.close();
  });
});
