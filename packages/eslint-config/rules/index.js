import noNumberMoney from './no-number-money.js';
import noPrimitiveToken from './no-primitive-token.js';
import noRawDesignValues from './no-raw-design-values.js';
import noRawFetch from './no-raw-fetch.js';
import noRawDbConnection from './no-raw-db-connection.js';
import noSchemaLiteral from './no-schema-literal.js';
import noUnprefixedCache from './no-unprefixed-cache.js';

export const rules = {
  'no-number-money': noNumberMoney,
  'no-primitive-token': noPrimitiveToken,
  'no-raw-design-values': noRawDesignValues,
  'no-raw-fetch': noRawFetch,
  'no-raw-db-connection': noRawDbConnection,
  'no-schema-literal': noSchemaLiteral,
  'no-unprefixed-cache': noUnprefixedCache,
};
export default { meta: { name: '@koovela/eslint-plugin' }, rules };
