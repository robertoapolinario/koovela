import { isPlatformFile } from './_scope.js';

// O schema é escolhido só pelo resolvedor (REQ-TEN-040): nada de withSchema nem nome de schema em
// SQL cru, que permitiria uma consulta atravessar schemas de tenant.
const SCHEMA_NAME = /\b([tro]_[0-9a-f]{32}\w*|koovela_[a-z_]+)\s*\./i;

const literalText = (arg) => {
  if (!arg) return undefined;
  if (arg.type === 'Literal' && typeof arg.value === 'string') return arg.value;
  if (arg.type === 'TemplateLiteral') return arg.quasis.map((q) => q.value.cooked ?? '').join(' ');
  return undefined;
};

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Proíbe withSchema e nome de schema em SQL fora de packages/platform' },
    messages: {
      withSchema: 'withSchema fora do resolvedor: use db.forTenant() ou db.global() de @koovela/platform-tenancy.',
      schemaInSql: 'Nome de schema escrito no SQL: o schema vem do resolvedor (db.forTenant() / db.global()).',
    },
    schema: [],
  },
  create(context) {
    if (isPlatformFile(context.filename)) return {};
    return {
      CallExpression(node) {
        const c = node.callee;
        if (c.type !== 'MemberExpression' || c.property.type !== 'Identifier') return;
        if (c.property.name === 'withSchema') return context.report({ node, messageId: 'withSchema' });
        const onSql = c.object.type === 'Identifier' && c.object.name === 'sql';
        if (onSql && ['raw', 'table', 'id', 'ref'].includes(c.property.name)) {
          const text = literalText(node.arguments[0]);
          if (text && SCHEMA_NAME.test(text)) context.report({ node, messageId: 'schemaInSql' });
        }
      },
    };
  },
};
