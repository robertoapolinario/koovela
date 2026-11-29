import { MySqlContainer, type StartedMySqlContainer } from '@testcontainers/mysql';
import { RabbitMQContainer, type StartedRabbitMQContainer } from '@testcontainers/rabbitmq';
import { RedisContainer, type StartedRedisContainer } from '@testcontainers/redis';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';

/**
 * Imagens fixadas (REQ-FND-004). As mesmas versões do infra/compose/dev.yml;
 * o Dependabot atualiza as duas.
 */
export const IMAGES = {
  mysql: 'mysql:8.4.11',
  redis: 'redis:7.4.10-alpine',
  rabbitmq: 'rabbitmq:4.2.3-management-alpine',
  // S3 com object lock (spec 004): o mesmo do serviço `audit-s3` do infra/compose/dev.yml.
  auditS3: 'versity/versitygw@sha256:8319a530d08d537426e2f855bae5280709795dc73a3f0c347973ef915d6343c5',
} as const;

export async function startMysql(): Promise<StartedMySqlContainer> {
  return new MySqlContainer(IMAGES.mysql)
    .withRootPassword('test-root')
    .withCommand(['--character-set-server=utf8mb4', '--collation-server=utf8mb4_0900_ai_ci', '--default-time-zone=+00:00'])
    .start();
}

export async function startRedis(): Promise<StartedRedisContainer> {
  return new RedisContainer(IMAGES.redis).start();
}

export async function startRabbit(): Promise<StartedRabbitMQContainer> {
  return new RabbitMQContainer(IMAGES.rabbitmq).start();
}

/** S3 local com object lock (versitygw), para os selos e exportações da trilha (spec 004). */
export const AUDIT_S3_CREDENTIALS = { accessKeyId: 'koovela-test', secretAccessKey: 'koovela-test-secret' } as const;
export async function startAuditS3(): Promise<StartedTestContainer & { endpoint(): string }> {
  const c = await new GenericContainer(IMAGES.auditS3)
    .withEntrypoint(['sh', '-c', 'mkdir -p /data/objects /data/versions && exec versitygw posix --versioning-dir /data/versions /data/objects'])
    .withEnvironment({ ROOT_ACCESS_KEY: AUDIT_S3_CREDENTIALS.accessKeyId, ROOT_SECRET_KEY: AUDIT_S3_CREDENTIALS.secretAccessKey, VGW_REGION: 'auto' })
    .withExposedPorts(7070)
    .withWaitStrategy(Wait.forListeningPorts())
    .start();
  return Object.assign(c, { endpoint: () => `http://${c.getHost()}:${c.getMappedPort(7070)}` });
}

export type { StartedMySqlContainer, StartedRabbitMQContainer, StartedRedisContainer };
