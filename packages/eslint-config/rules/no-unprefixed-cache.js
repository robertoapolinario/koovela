import { isPlatformFile } from './_scope.js';

// Chave de cache e mensagem sempre com o tenant aplicado pelos helpers (REQ-TEN-043).
const REDIS_COMMANDS = new Set([
  'get', 'set', 'setex', 'setnx', 'getset', 'getdel', 'del', 'unlink', 'exists', 'expire', 'pexpire', 'ttl', 'incr', 'incrby', 'decr', 'decrby',
  'hget', 'hset', 'hdel', 'hgetall', 'hincrby', 'sadd', 'srem', 'smembers', 'sismember', 'zadd', 'zrem', 'zrange', 'zrangebyscore',
  'lpush', 'rpush', 'lpop', 'rpop', 'lrange', 'mget', 'mset', 'watch',
]);
const PUBLISH = new Set(['publish', 'sendToQueue']);
const objectName = (obj) => {
  if (obj.type === 'Identifier') return obj.name;
  if (obj.type === 'MemberExpression' && obj.property.type === 'Identifier') return obj.property.name;
  return '';
};
const isHelperCall = (arg) => arg?.type === 'CallExpression' && arg.callee.type === 'Identifier' && ['redisKey', 'lockKey', 'globalKey'].includes(arg.callee.name);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Exige redisKey/lockKey (ou globalKey, para dado global de propósito) no Redis e proíbe publicar direto no AMQP fora de packages/platform' },
    messages: {
      rawKey: 'Chave de Redis sem o tenant: use redisKey() ou lockKey() de @koovela/platform-tenancy.',
      rawPublish: 'Publicação direta no AMQP: grave o evento na outbox (@koovela/platform-outbox), que leva o tenant.',
    },
    schema: [],
  },
  create(context) {
    if (isPlatformFile(context.filename)) return {};
    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type !== 'MemberExpression' || c.property.type !== 'Identifier') return;
        const name = objectName(c.object);
        if (/redis/i.test(name) && REDIS_COMMANDS.has(c.property.name.toLowerCase()) && !isHelperCall(node.arguments[0])) {
          context.report({ node, messageId: 'rawKey' });
        }
        if (/^(ch|channel|amqp\w*|publisher)$/i.test(name) && PUBLISH.has(c.property.name)) context.report({ node, messageId: 'rawPublish' });
      },
    };
  },
};
