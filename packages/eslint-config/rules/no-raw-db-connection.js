import { isPlatformFile } from './_scope.js';

// Conexão com o banco só pelo resolvedor de schema de @koovela/platform-tenancy (REQ-TEN-040).
const DRIVERS = /^(mysql2|mysql2\/promise|mysql|mariadb)$/;

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Proíbe montar conexão com o banco fora de packages/platform' },
    messages: {
      rawDriver: 'Driver de banco importado direto ({{source}}): use db.forTenant() ou db.global() de @koovela/platform-tenancy.',
      rawDialect: 'Dialeto do Kysely importado direto: use db.forTenant() ou db.global() de @koovela/platform-tenancy.',
      rawKysely: 'Instância de Kysely montada à mão: use db.forTenant() ou db.global() de @koovela/platform-tenancy.',
    },
    schema: [],
  },
  create(context) {
    if (isPlatformFile(context.filename)) return {};
    return {
      ImportDeclaration(node) {
        const source = String(node.source.value);
        if (DRIVERS.test(source)) return context.report({ node, messageId: 'rawDriver', data: { source } });
        if (source !== 'kysely' || node.importKind === 'type') return;
        for (const s of node.specifiers) {
          if (s.type === 'ImportSpecifier' && s.importKind !== 'type' && /Dialect$/.test(s.imported.name ?? s.imported.value)) {
            context.report({ node: s, messageId: 'rawDialect' });
          }
        }
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Kysely') context.report({ node, messageId: 'rawKysely' });
      },
    };
  },
};
