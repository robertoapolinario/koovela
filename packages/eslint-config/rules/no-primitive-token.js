// Interface usa só tokens semânticos (D56, constituição 3.2.0, princípio XI): os primitivos
// color.brand.<cor>.<passo>, color.neutral.<passo> e color.feedback.<tipo>.<passo> ficam em packages/design-tokens.
// Pega tokens.color.brand…, `const c = tokens.color; c.neutral[…]`, `c.feedback.error['700']` e var(--color-brand-…) em texto.
export const PRIMITIVE_CSS_VAR = /--color-(?:brand|neutral)-[a-z0-9-]+|--color-(?:brand|neutral)\b|--color-feedback-[a-z]+-\d+/;
const PRIMITIVE_GROUPS = new Set(['brand', 'neutral']);
// Exceções: o próprio pacote de tokens e este pacote de regras (testes da regra citam os primitivos).
const EXEMPT = /(?:^|[\\/])packages[\\/](?:design-tokens|eslint-config)[\\/]/;

const propName = (node) => (node.computed ? (node.property.type === 'Literal' ? String(node.property.value) : null) : node.property.name);

export default {
  meta: {
    type: 'problem',
    docs: { description: 'Proíbe tokens primitivos fora de packages/design-tokens; use os semânticos' },
    messages: {
      semantic: 'Token primitivo "{{name}}": use um token semântico (color.text.*, color.surface.*, color.border.*, color.feedback.*, state.*).',
    },
    schema: [],
  },
  create(context) {
    const filename = context.filename ?? context.getFilename();
    if (EXEMPT.test(filename)) return {};
    const sourceCode = context.sourceCode ?? context.getSourceCode();

    /** O nó é o grupo `color` dos tokens: `<x>.color` ou uma variável inicializada com `<x>.color`. */
    function isColorGroup(node) {
      if (node.type === 'MemberExpression') return propName(node) === 'color';
      if (node.type === 'Identifier') {
        let scope = sourceCode.getScope ? sourceCode.getScope(node) : context.getScope();
        while (scope) {
          const v = scope.set.get(node.name);
          if (v) {
            const def = v.defs[0];
            const init = def?.node?.type === 'VariableDeclarator' ? def.node.init : null;
            return !!init && init.type === 'MemberExpression' && propName(init) === 'color';
          }
          scope = scope.upper;
        }
      }
      return false;
    }

    function checkString(node, value) {
      if (typeof value !== 'string') return;
      const m = PRIMITIVE_CSS_VAR.exec(value);
      if (m) context.report({ node, messageId: 'semantic', data: { name: m[0] } });
    }

    return {
      MemberExpression(node) {
        const name = propName(node);
        if (name && PRIMITIVE_GROUPS.has(name) && isColorGroup(node.object)) {
          context.report({ node, messageId: 'semantic', data: { name: `color.${name}` } });
          return;
        }
        // color.feedback.<tipo>.<passo>
        if (name && /^\d+$/.test(name) && node.object.type === 'MemberExpression' && node.object.object.type === 'MemberExpression') {
          const group = node.object.object;
          if (propName(group) === 'feedback' && isColorGroup(group.object)) {
            context.report({ node, messageId: 'semantic', data: { name: `color.feedback.${propName(node.object)}.${name}` } });
          }
        }
      },
      Literal(node) { checkString(node, node.value); },
      TemplateElement(node) { checkString(node, node.value?.cooked); },
    };
  },
};
