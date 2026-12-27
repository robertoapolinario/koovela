import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { expect } from 'vitest';
import { parse } from 'yaml';

interface Contract {
  readonly paths: Record<string, Record<string, { readonly responses: Record<string, { readonly content?: { readonly 'application/json': { readonly schema: unknown } } }> }>>;
  readonly components: { readonly schemas: Record<string, unknown> };
}
const contract = parse(readFileSync(new URL('../../../../packages/contracts/openapi/reviews.openapi.yaml', import.meta.url), 'utf8')) as Contract;
const local = (schema: unknown) => JSON.parse(JSON.stringify(schema).replaceAll('#/components/schemas/', 'reviews#/$defs/'));
const ajv = new Ajv2020({ strict: false, allErrors: true });
addFormats.default(ajv);
ajv.addSchema({ $id: 'reviews', $defs: local(contract.components.schemas) });

/** A resposta 200 tem o formato do contrato e nenhum campo que ele não declare. */
export function expectContract(path: string, method: string, body: unknown): void {
  const schema = contract.paths[path]?.[method]?.responses['200']?.content?.['application/json'].schema;
  expect(schema, `${method} ${path} sem resposta no contrato`).toBeDefined();
  const validate = ajv.compile({ ...local(schema), unevaluatedProperties: false });
  expect(validate(body) ? [] : validate.errors).toEqual([]);
}
