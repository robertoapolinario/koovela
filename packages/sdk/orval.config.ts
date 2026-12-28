import { defineConfig } from 'orval';

/**
 * SDK gerado dos contratos (REQ-FND-070): cliente fetch + hooks TanStack Query (web e React Native)
 * e esquemas Zod (serviços e validação). Nada de URL ou payload montado à mão nos clientes.
 */
// O Problem Details é um JSON Schema separado, referenciado pelos contratos.
const parserOptions = { externalRefs: { allow: ['../schemas/problem-details.schema.json', '../schemas/audit-record.schema.json'] } };
const gateway = { target: '../contracts/openapi/gateway.openapi.yaml', parserOptions };
// Spec 002: o cliente só leva a API de operação (`admin`, tela G03). A API `internal` é chamada
// apenas por serviços e fica fora do cliente de navegador; os esquemas Zod cobrem o contrato inteiro.
const tenancy = { target: '../contracts/openapi/tenancy.openapi.yaml', parserOptions };
// Spec 003: o cliente leva as rotas de app e web (tag `client`); a interna de pré-cadastro fica de fora.
const identity = { target: '../contracts/openapi/identity.openapi.yaml', parserOptions };
// Spec 004: G09, G10 e a trilha do painel (tag `client`); a rota interna do gateway fica de fora.
const backoffice = { target: '../contracts/openapi/backoffice-audit-flags.openapi.yaml', parserOptions };
// Spec 005: negócio, filiais, onboarding, página pública e as ações mínimas do back-office (tag `client`).
const business = { target: '../contracts/openapi/business.openapi.yaml', parserOptions };
// Spec 006: catálogo de serviços, combos e pacotes (tag `client`; rotas internas fora do navegador).
const catalog = { target: '../contracts/openapi/catalog.openapi.yaml', parserOptions };

export default defineConfig({
  client: {
    input: gateway,
    output: {
      target: 'src/generated/client/gateway.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      clean: true,
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  zod: {
    input: gateway,
    output: { target: 'src/generated/zod/gateway.ts', client: 'zod', mode: 'single', clean: true },
  },
  tenancyAdminClient: {
    input: { ...tenancy, filters: { tags: ['admin'] } },
    output: {
      target: 'src/generated/tenancy/admin-client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  identityClient: {
    input: { ...identity, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/identity/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  identityZod: {
    input: identity,
    output: { target: 'src/generated/identity/zod.ts', client: 'zod', mode: 'single' },
  },
  backofficeClient: {
    input: { ...backoffice, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/backoffice/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  backofficeZod: {
    input: backoffice,
    output: { target: 'src/generated/backoffice/zod.ts', client: 'zod', mode: 'single' },
  },
  tenancyZod: {
    input: tenancy,
    output: { target: 'src/generated/tenancy/zod.ts', client: 'zod', mode: 'single' },
  },
  businessClient: {
    input: { ...business, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/business/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  businessZod: {
    input: business,
    output: { target: 'src/generated/business/zod.ts', client: 'zod', mode: 'single' },
  },
  catalogClient: {
    input: { ...catalog, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/catalog/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  catalogZod: {
    input: catalog,
    output: { target: 'src/generated/catalog/zod.ts', client: 'zod', mode: 'single' },
  },
  workforceClient: {
    input: { target: '../contracts/openapi/workforce.openapi.yaml', parserOptions, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/workforce/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  workforceZod: {
    input: { target: '../contracts/openapi/workforce.openapi.yaml', parserOptions },
    output: { target: 'src/generated/workforce/zod.ts', client: 'zod', mode: 'single' },
  },
  schedulingClient: {
    input: { target: '../contracts/openapi/availability.openapi.yaml', parserOptions, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/scheduling/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  schedulingZod: {
    input: { target: '../contracts/openapi/availability.openapi.yaml', parserOptions },
    output: { target: 'src/generated/scheduling/zod.ts', client: 'zod', mode: 'single' },
  },
  appointmentsClient: {
    input: { target: '../contracts/openapi/appointments.openapi.yaml', parserOptions, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/appointments/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  appointmentsZod: {
    input: { target: '../contracts/openapi/appointments.openapi.yaml', parserOptions },
    output: { target: 'src/generated/appointments/zod.ts', client: 'zod', mode: 'single' },
  },
  paymentsClient: {
    input: { target: '../contracts/openapi/payments.openapi.yaml', parserOptions, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/payments/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  policyClient: {
    input: { target: '../contracts/openapi/policy.openapi.yaml', parserOptions, filters: { tags: ['client'] } },
    output: {
      target: 'src/generated/policy/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  paymentsZod: {
    input: { target: '../contracts/openapi/payments.openapi.yaml', parserOptions },
    output: { target: 'src/generated/payments/zod.ts', client: 'zod', mode: 'single' },
  },
  seriesClient: {
    input: { target: '../contracts/openapi/series.openapi.yaml', parserOptions },
    output: {
      target: 'src/generated/series/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  seriesZod: {
    input: { target: '../contracts/openapi/series.openapi.yaml', parserOptions },
    output: { target: 'src/generated/series/zod.ts', client: 'zod', mode: 'single' },
  },
  // Spec 016: avaliações; cada história acrescenta as suas rotas ao contrato.
  reviewsClient: {
    input: { target: '../contracts/openapi/reviews.openapi.yaml', parserOptions },
    output: {
      target: 'src/generated/reviews/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  reviewsZod: {
    input: { target: '../contracts/openapi/reviews.openapi.yaml', parserOptions },
    output: { target: 'src/generated/reviews/zod.ts', client: 'zod', mode: 'single' },
  },
  // Spec 014: fila de espera e horário ocioso; cada história acrescenta as suas rotas ao contrato.
  waitlistClient: {
    input: { target: '../contracts/openapi/waitlist-idle.openapi.yaml', parserOptions },
    output: {
      target: 'src/generated/waitlist/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  waitlistZod: {
    input: { target: '../contracts/openapi/waitlist-idle.openapi.yaml', parserOptions },
    output: { target: 'src/generated/waitlist/zod.ts', client: 'zod', mode: 'single' },
  },
  // Spec 020: anotações de atendimento, consentimento e ficha; cada história acrescenta as suas rotas.
  careNotesClient: {
    input: { target: '../contracts/openapi/care-records.openapi.yaml', parserOptions },
    output: {
      target: 'src/generated/care-notes/client.ts',
      client: 'react-query',
      httpClient: 'fetch',
      mode: 'single',
      override: { mutator: { path: 'src/http.ts', name: 'koovelaFetch' } },
    },
  },
  careNotesZod: {
    input: { target: '../contracts/openapi/care-records.openapi.yaml', parserOptions },
    output: { target: 'src/generated/care-notes/zod.ts', client: 'zod', mode: 'single' },
  },
});
