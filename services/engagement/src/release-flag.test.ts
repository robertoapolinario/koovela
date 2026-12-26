import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { newId } from '@koovela/platform-outbox';
import { ACTOR_HEADER, encodeActor, GATEWAY_TOKEN_HEADER, uuidToBin } from '@koovela/platform-tenancy';
import { withFlag } from '@koovela/testing/with-flag';
import { engagementPlugin } from './plugin.ts';

(globalThis as { describe?: typeof describe }).describe ??= describe;

/** Banco de mentira: conhece o tenant do agendamento e conta quem chegou aos dados do tenant. */
function spaces() {
  const reached: string[] = [];
  const query = (row: unknown) => {
    const q: Record<string, unknown> = { executeTakeFirst: async () => row };
    for (const m of ['selectFrom', 'select', 'selectAll', 'where']) q[m] = () => q;
    return q;
  };
  return { reached, spaces: { global: query({ tenant_id: uuidToBin(newId()) }), tenant: (id: string) => (reached.push(id), query(undefined)), destroy: async () => undefined } as never };
}

// T036 — flag de liberação da spec 016 no servidor.
withFlag('engagement.reviews', [true, false], (on, flags) => {
  it(on ? 'ligada, a rota consulta o atendimento no tenant' : 'desligada, a rota responde 404 sem ler dado nenhum do tenant', async () => {
    const db = spaces();
    const app = Fastify();
    await app.register(engagementPlugin, { spaces: db.spaces, gatewayToken: 'g'.repeat(40), enabled: () => Boolean(flags['engagement.reviews']) });
    const res = await app.inject({
      method: 'GET',
      url: `/v1/consumer/appointments/${newId()}/review`,
      headers: { [GATEWAY_TOKEN_HEADER]: 'g'.repeat(40), [ACTOR_HEADER]: encodeActor({ kind: 'consumer', subject_id: newId(), session_id: newId(), auth_time: 0 }) },
    });
    expect(res.statusCode).toBe(404);
    expect(db.reached).toHaveLength(on ? 1 : 0);
    await app.close();
  });
});
