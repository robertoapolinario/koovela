import { afterAll, beforeAll, expect, it } from 'vitest';
import { createEnvelope, type Envelope } from '@koovela/platform-outbox';
import { currentContext, type RequestContext } from '@koovela/platform-tenant-context';
import { startMysql, type StartedMySqlContainer } from '@koovela/testing/containers';
import { domainLockDb, runJobOnce } from './index.ts';

// A avaliação nunca era publicada: a tarefa levava `job:<nome>` como correlação, e o envelope só aceita UUID.
let mysql: StartedMySqlContainer;
let lockDb: ReturnType<typeof domainLockDb>;
beforeAll(async () => {
  mysql = await startMysql();
  process.env['MYSQL_USER_DEMO'] = 'root';
  process.env['MYSQL_PASSWORD_DEMO'] = 'test-root';
  lockDb = domainLockDb('demo', mysql.getHost(), mysql.getPort(), null);
}, 180_000);
afterAll(async () => {
  delete process.env['MYSQL_USER_DEMO'];
  delete process.env['MYSQL_PASSWORD_DEMO'];
  await lockDb?.destroy();
  await mysql?.stop();
});

it('o evento publicado por uma tarefa periódica tem correlação válida, uma por rodada', async () => {
  const seen: { ctx: RequestContext; env: Envelope }[] = [];
  const job = {
    name: 'publicar',
    everyMs: 60_000,
    run: async () => {
      const ctx = currentContext() as RequestContext;
      seen.push({ ctx, env: createEnvelope({ event_type: 'demo.item.published.v1', tenant_id: null, actor: { type: 'system', id: 'demo' }, correlation_id: ctx.correlation_id, data: {} }) });
    },
  };
  expect(await runJobOnce(lockDb, lockDb, 'demo', job)).toBe('ran');
  expect(await runJobOnce(lockDb, lockDb, 'demo', job)).toBe('ran');
  expect(seen.map((s) => s.ctx.request_id)).toEqual(['job:publicar', 'job:publicar']);
  expect(seen[0]?.env.correlation_id).not.toBe(seen[1]?.env.correlation_id);
  expect(currentContext()).toBeUndefined();
});
