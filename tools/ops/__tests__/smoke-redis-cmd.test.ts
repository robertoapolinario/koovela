import { describe, expect, it } from 'vitest';
import { buildSshRedisOtpCommand } from '../src/smoke.ts';

describe('buildSshRedisOtpCommand', () => {
  it('usa docker exec koovela-redis-1 quando existir e mantém fallback para db-host.yml', () => {
    const cmd = buildSshRedisOtpCommand('+5511999990000');

    expect(cmd).toContain('sudo docker inspect koovela-redis-1 >/dev/null 2>&1');
    expect(cmd).toContain('sudo docker exec koovela-redis-1 sh -c');
    expect(cmd).toContain('sudo docker compose -f /opt/koovela/infra/compose/db-host.yml --env-file /etc/koovela/data.env exec -T redis sh -c');
    expect(cmd).toContain('LINDEX sms:fake:+5511999990000 0');
  });

  it('recusa formato E.164 inválido', () => {
    expect(() => buildSshRedisOtpCommand('11999990000')).toThrow('Formato E.164 inválido');
    expect(() => buildSshRedisOtpCommand('+5511;id')).toThrow('Formato E.164 inválido');
  });
});
