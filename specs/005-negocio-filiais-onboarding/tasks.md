---
description: "Lista de tarefas da spec 005 — Negócio, filiais e onboarding"
---

# Tasks: Negócio, filiais e onboarding

**Input**: documentos de `specs/005-negocio-filiais-onboarding/` (locais, fora do repositório público).

**Prerequisites**: [plan.md](./plan.md), [spec.md](./spec.md), [research.md](./research.md), [data-model.md](./data-model.md), [contracts/](./contracts/), [quickstart.md](./quickstart.md); specs 001 a 004 concluídas e a **correção da 003** (cadastro de conta de equipe pela própria pessoa, sessão sem tenant restrita ao onboarding e vínculo de Proprietário direto) integrada na `main` (análise de 2026-11-29, C1).

**Tests**: incluídos. O Princípio VIII (portão G-VIII) exige testes escritos antes do código. Em cada história, as tarefas de teste vêm primeiro e DEVEM falhar antes da implementação.

**Organization**: por história de usuário (US1–US6), na ordem de prioridade da spec (P1: US1, US2, US3; P2: US4, US5, US6). O registro global de slugs, o catálogo de verticais e os termos ficam na fundação porque o onboarding do autônomo (US1) depende deles.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: pode rodar em paralelo (arquivos diferentes, sem dependência de tarefa incompleta).
- **[Story]**: história de usuário (US1…US6).
- Caminhos relativos à raiz do repositório `koovela/`, na estrutura do plan.md.

---

## Phase 1: Setup

- [X] T001 Criar as pastas do domínio em `services/tenancy/src/{onboarding,business,branches,hours,slugs,client-profile,public}/` e registrar as rotas novas no plugin do `tenancy`.
- [X] T002 [P] Criar os pacotes `packages/platform/geo/` e `packages/platform/media/` (`package.json`, `tsconfig.json`, `src/index.ts`).
- [X] T003 [P] Adicionar as dependências fixadas: `sharp`, `qrcode`, `pdf-lib` e `date-holidays` no `tenancy`; `maplibre-gl` no `tenant-web` e no `consumer-web`.
- [X] T004 [P] Copiar os contratos para `packages/contracts/openapi/business.openapi.yaml` e `packages/contracts/asyncapi/business-events.asyncapi.yaml` (fonte: `specs/005-negocio-filiais-onboarding/contracts/`), rodar `pnpm contracts:generate` e incluir as ações novas em `packages/contracts/rbac/permissions.yaml`, com `audit_category` nas que REQ-NEG-071 lista, `justification_required` na troca de slug e na faixa do sinal de saúde, e `sensitive: true` nas ações administrativas/financeiras (`tenant.client_profile.update`, `tenant.terms.accept`, `branch.change_state`, `slug.change_by_support`, `tenancy_setting.health_deposit_range.update`). Para cada ação auditada com rota, acrescentar o cenário em `services/tenancy/src/audit-coverage.scenarios.ts` (teste gerado da 004) e as rotas novas nos prefixos do `core-proxy` do gateway (`/v1/onboarding/`, `/v1/slugs/`, `/v1/verticals`, `/v1/cep/`, `/v1/admin/slugs`, `/v1/admin/settings/`).
- [X] T005 [P] Adicionar ao esquema de `packages/platform/config/` as chaves `BRASILAPI_BASE_URL`, `NOMINATIM_BASE_URL`, `NOMINATIM_USER_AGENT` (genérico), `CLOUDFLARE_PURGE_TOKEN` (`secret: true`), `CDN_BASE_URL` e `MEDIA_MAX_BYTES`, e atualizar o `.env.example`.

---

## Phase 2: Foundational (pré-requisitos bloqueantes)

**Purpose**: tabelas, registro global de slugs, verticais, termos e as bibliotecas `geo` e `media`.

**⚠️ CRITICAL**: nenhuma história começa antes desta fase.

### Testes da fundação (escrever primeiro; devem falhar)

- [X] T006 [P] Teste do normalizador e validador de slug em `services/tenancy/src/slugs/normalize.test.ts`: NFD sem acentos, minúsculas, `[a-z0-9-]`, 3 a 50 caracteres, sem hífen nas pontas nem hífen duplo (`--`), recusa de sequências com 8+ dígitos contínuos (CPF e telefone; CONST IV) e recusa de reservados e ofensivos (REQ-NEG-040).
- [X] T007 [P] Teste da corrida de slug em `services/tenancy/src/slugs/race.int.test.ts`: dois pedidos simultâneos do mesmo slug resultam em exatamente um vencedor (`data-model.md` `tenancy_slug_registry.slug`).
- [X] T008 [P] Teste de `packages/platform/geo` em `packages/platform/geo/src/geo.test.ts`: CEP pela BrasilAPI, geocodificação com cache e limite de 1 req/s do Nominatim, e falha que devolve "marcar no mapa"; a consulta ao Nominatim nunca leva complemento e, com `address_visibility = neighborhood`, também não leva o número (só rua, bairro, cidade, UF e CEP), verificado pela requisição capturada (CONST IV, REQ-NEG-051).
- [X] T009 [P] Teste de `packages/platform/media` em `packages/platform/media/src/media.test.ts`: limite de tamanho, conversão para AVIF e WebP em 3 larguras, gravação no R2 (versitygw em dev e testes, como na 004) e URL em `cdn.koovela.com` (REQ-NEG-056); a imagem servida não tem EXIF, GPS nem outros metadados, verificado com uma foto de teste que traz localização (regra de dados pessoais da spec, "fotos enviadas passam por remoção de metadados").

### Implementação da fundação

- [X] T010 Criar as migrações globais em `services/tenancy/migrations/0005_business_globals.ts`, em `koovela_platform`:
  - `tenancy_slug_registry`: PK `data-model.md` `tenancy_slug_registry.slug`; CHECK em `data-model.md` `tenancy_slug_registry.state` e `data-model.md` `tenancy_slug_registry.kind` (só `business`); `data-model.md` `tenancy_slug_registry.redirect_to` e `data-model.md` `tenancy_slug_registry.reserved_at`;
  - `tenancy_reserved_term` (`data-model.md` `tenancy_reserved_term.kind`), `tenancy_vertical` e `tenancy_terms_document` (`data-model.md` `tenancy_terms_document.document_type`);
  - `tenancy_setting` (`data-model.md` `tenancy_setting.setting_key`, `tenancy_setting.value`), sem semente (faixa do sinal de saúde pendente da `[PEN-08]`);
  - em `koovela_projections`, a `tenancy_business_slug` já existe (003, `0004_business_slug_projection.ts`) com o `tenancy` como dono de escrita; nada a criar.
- [X] T011 Criar as migrações do schema do tenant em `services/tenancy/migrations/0006_business_tenant.ts`:
  - `tenancy_client_profile` (`data-model.md` `tenancy_client_profile.person_type`, `tenancy_client_profile.document`, `tenancy_client_profile.fiscal_address`);
  - `tenancy_business`: CHECK em `data-model.md` `tenancy_business.state` e `tenancy_business.price_display`; `tenancy_business.name` com 1 a 80 caracteres; `tenancy_business.description` com até 1.000;
  - `tenancy_branch`: CHECK em `tenancy_branch.state` e `tenancy_branch.address_visibility`; UNIQUE `(business_id, slug)`;
  - `tenancy_opening_hours` (`data-model.md` `tenancy_opening_hours.weekday`, `tenancy_opening_hours.start_local`, `tenancy_opening_hours.end_local`) e `tenancy_hours_exception` (`data-model.md` `tenancy_hours_exception.kind`, `tenancy_hours_exception.confirmed`);
  - `tenancy_terms_acceptance` (`data-model.md` `tenancy_terms_acceptance.document_type`, append-only);
  - `tenancy_onboarding_progress` (`data-model.md` `tenancy_onboarding_progress.steps`), `tenancy_publication_readiness` (`data-model.md` `tenancy_publication_readiness.terms_ok`, `tenancy_publication_readiness.has_published_service`, `tenancy_publication_readiness.has_professional_with_hours`) e `tenancy_page_visit_daily` (`data-model.md` `tenancy_page_visit_daily.branch_key`, `data-model.md` `tenancy_page_visit_daily.source`);
  - `tenancy_outbox` e `tenancy_inbox` no schema do tenant (`createOutboxTables`; `data-model.md` `tenancy_outbox`; research R14).
- [X] T012 Semear `tenancy_vertical` com as categorias da DF 4.1 (cluster A ativo, cluster B com `data-model.md` `tenancy_vertical.price_display` = `never` e `data-model.md` `tenancy_vertical.health_restrictions` = `true`, fases 2 e 3 desativadas) e `tenancy_reserved_term` com as rotas, os subdomínios, `.well-known` (`kind = route`) e lista inicial de termos ofensivos (`data-model.md` `tenancy_reserved_term.kind` = `offensive`), em `services/tenancy/seeds/verticals.ts` (`data-model.md` `tenancy_vertical.cluster`, `tenancy_vertical.vocabulary`, `tenancy_vertical.phase`, `tenancy_vertical.enabled`; REQ-NEG-002/003/040).
- [X] T013 Implementar o registro de slugs em `services/tenancy/src/slugs/registry.ts`: validar formato sem `--` nem 8+ dígitos contínuos (CPF/telefone, CONST IV), reservar por `INSERT` com `data-model.md` `tenancy_slug_registry.kind = business` (slug de filial não entra no registro global) antes de criar o negócio, ativar na publicação de forma idempotente, nunca liberar `redirect` nem `blocked`, apagar por job as reservas `reserved` sem negócio há mais de 30 min (`data-model.md` `tenancy_slug_registry.reserved_at`), e manter a projeção `tenancy_business_slug` por evento com invalidação do cache `slug:{slug}` (research R2; REQ-NEG-040/042). `businesses` entra nos termos reservados.
- [X] T014 [P] Implementar `packages/platform/geo/src/{cep,geocode,rate-limit}.ts`: BrasilAPI, Nominatim com cache Redis e fila de 1 req/s, e cálculo do centróide do bairro (research R6). A função `geocode(address, visibility)` monta a consulta sem complemento e, quando `visibility = neighborhood`, também sem número; o ponto exato é ajustado pelo Proprietário no mapa.
- [X] T015 [P] Implementar `packages/platform/media/src/{upload,transform}.ts`: `sharp` para AVIF e WebP em 3 larguras, com remoção explícita de todos os metadados (EXIF, GPS, XMP, IPTC; nunca `withMetadata`) e orientação aplicada antes, R2 e URL do CDN. O original enviado não é guardado.
- [X] T016 Implementar os documentos de termos e o aceite em `services/tenancy/src/client-profile/terms.ts`: registro append-only com hash, versão, IP, aparelho e horário (`data-model.md` `tenancy_terms_document.document_type`, `tenancy_terms_acceptance.document_type`, `tenancy_terms_acceptance.document_sha256`, `tenancy_terms_acceptance.version`; REQ-NEG-061), com `audit.record()` da 004 na mesma transação (REQ-NEG-071), mais `pnpm koovela terms publish --version` em `tools/koovela-cli/src/commands/terms.ts`.
- [X] T017 Implementar a máquina de estados do negócio e da filial em `services/tenancy/src/business/states.ts` e `services/tenancy/src/branches/states.ts`, com as transições de `data-model.md` §4, auditoria pela 004 e eventos `tenancy.business.{published,unpublished,updated}.v1` e `tenancy.branch.{created,state_changed,updated}.v1` (REQ-NEG-071).
- [X] T074 Implementar o relay do outbox por schema de tenant em `services/tenancy/src/outbox/tenant-relay.ts`, registrado no `workers`: percorre os tenants `active` em lotes, `relayOnce` na conexão de cada schema pelo resolvedor, métrica de atraso por tenant; teste em `services/tenancy/src/outbox/tenant-relay.int.test.ts` (dois tenants, rollback não publica, reentrega sem duplicar; CONST IX; research R14).
- [X] T018 Atualizar o plugin `services/gateway/src/plugins/tenant-resolution.ts` para ler a projeção `business_slug`, com cache Redis de TTL 5 min, e responder 301 a slug `redirect` (REQ-NEG-072).

**Checkpoint**: slugs, verticais, termos e as bibliotecas `geo` e `media` prontos.

---

## Phase 3: User Story 1 - Autônomo pronto para receber agendamento em minutos (Priority: P1) 🎯 MVP

**Goal**: o caminho "trabalho sozinho(a)" cria o Cliente, provisiona o tenant e cria o negócio com a filial única automática. A pessoa recebe os papéis de Proprietária e Colaboradora. A lista de prontidão leva à publicação, com link e QR, sem as palavras "filial", "colaborador" ou "comissão".

**Independent Test**: uma pessoa sem conta percorre o onboarding do autônomo até ver o link publicado, com o tempo medido (quickstart §1).

### Tests for User Story 1 ⚠️

- [X] T019 [P] [US1] Teste de contrato de `startOnboarding`, `getOnboardingProgress`, `listVerticals`, `lookupCep`, `checkSlug`, `createBusiness` (2º negócio no mesmo tenant, REQ-NEG-001), `getReadiness` e `publishBusiness` em `services/tenancy/src/http/business.contract.test.ts`.
- [X] T020 [P] [US1] Teste de integração em `services/tenancy/src/onboarding/solo.int.test.ts`:
  - provisionamento pedido de forma idempotente (002);
  - filial única criada em silêncio;
  - papéis `owner` e `professional` pelo contrato do `identity`;
  - pessoa que já é Colaboradora em outro tenant reaproveita a mesma `staff_account` e só ganha o vínculo `owner` no tenant novo (edge case);
  - evento `tenancy.client.onboarded.v1` com `path=solo`;
  - progresso retomado em outro aparelho (`data-model.md` `tenancy_onboarding_progress.steps`; REQ-NEG-010/011/013/014).
- [X] T021 [P] [US1] Teste da prontidão em `services/tenancy/src/business/readiness.int.test.ts`:
  - publicar exige termos, serviço publicado e profissional com horário (`data-model.md` `tenancy_publication_readiness.terms_ok`, `tenancy_publication_readiness.has_published_service`, `tenancy_publication_readiness.has_professional_with_hours`);
  - KYC e assinatura não bloqueiam (REQ-NEG-016).
- [X] T022 [P] [US1] Teste E2E em `apps/tenant-web/e2e/onboarding-solo.spec.ts`: fluxo O01 a O05 completo com stubs de eventos de 006 e 007; nenhuma ocorrência das palavras "filial", "colaborador" ou "comissão"; axe; tempo medido (SC-001).

### Implementation for User Story 1

- [X] T023 [US1] Implementar a orquestração do onboarding em `services/tenancy/src/onboarding/orchestrator.ts`:
  - gera o `tenant_id`;
  - pede o provisionamento (002);
  - cria a Proprietária pelo contrato do `identity`, reaproveitando a `person` e a `staff_account` do e-mail verificado quando já existirem (mesmo caminho da T053 da 003);
  - cria o negócio com a vertical e, no caminho solo, a filial única com `timezone` padrão (`data-model.md` `tenancy_branch.timezone`);
  - grava o caminho em `data-model.md` `tenancy_client_profile.onboarding_path` e salva o progresso em `data-model.md` `tenancy_onboarding_progress.steps` a cada passo (research R3).
- [X] T024 [US1] Implementar a espera do provisionamento (`continues_in_background` após 2 min + `notify_owner_by_email`) em `services/tenancy/src/onboarding/orchestrator.ts` (consulta a cada 3 s no front-end).
- [X] T025 [US1] Implementar a prontidão de publicação por eventos (`catalog.service.published.v1`, `workforce.professional.availability_set.v1` e `tenancy.terms.accepted.v1`) em `services/tenancy/src/business/readiness.ts` (`data-model.md` `tenancy_publication_readiness.terms_ok`, `tenancy_publication_readiness.has_published_service`, `tenancy_publication_readiness.has_professional_with_hours`), mais a publicação e a despublicação com a ativação do slug e `audit.record()` na mesma transação (REQ-NEG-015/016/071).
- [X] T026 [US1] Implementar as rotas `/v1/onboarding/*`, `/v1/verticals` (`listVerticals`), `/v1/cep/{cep}` (`lookupCep`), `/v1/slugs/availability` (com sugestões) e `/v1/tenant/businesses*` (listar, criar, editar — bloqueando alteração de `health_deposit_cents` em `support_session` —, prontidão, publicar, despublicar, `getPageVisits`) em `services/tenancy/src/http/business.ts`.
- [X] T027 [US1] Implementar `pnpm koovela fake-event <tipo> …` em `tools/koovela-cli/src/commands/fake-event.ts`, para simular os eventos de 006 e 007 enquanto elas não existem.
- [X] T028 [P] [US1] Implementar as telas O01 a O05 em `apps/tenant-web/app/routes/onboarding.tsx` (O03 e O05 só como passos encadeados que delegam às specs 006, 012 e 017) e a lista de passos no P01 em `apps/tenant-web/app/routes/dashboard.tsx`, usando o vocabulário da vertical.

**Checkpoint**: o autônomo publica o próprio link (quickstart §1).

---

## Phase 4: User Story 2 - Rede com várias filiais (Priority: P1)

**Goal**: caminho rede com várias filiais, cada uma com endereço, geolocalização, fuso e estado; clonagem em rascunho; encerramento seguro; categoria única por negócio.

**Independent Test**: criar 3 filiais, clonar uma e conferir que a nova herda a configuração e fica em rascunho (quickstart §2).

### Tests for User Story 2 ⚠️

- [X] T029 [P] [US2] Teste de contrato de `listBranches`, `createBranch`, `updateBranch`, `cloneBranch` e `changeBranchState` em `services/tenancy/src/http/business.contract.test.ts`.
- [X] T030 [P] [US2] Teste de integração em `services/tenancy/src/branches/branches.int.test.ts`:
  - clonagem copia horário, exceções futuras e exibição, mas não endereço, telefone e equipe; nasce `draft` (`data-model.md` `tenancy_branch.cloned_from_branch_id`; REQ-NEG-021);
  - encerrar com agendamentos futuros é recusado (*stub* da 009);
  - encerrar a última filial ativa despublica o negócio (REQ-NEG-023);
  - categoria diferente da do negócio é recusada (REQ-NEG-005);
  - o Gerente edita só a própria filial; outra filial responde 404 (REQ-NEG-070);
  - a Recepção lê filiais, horários e negócio, e qualquer escrita responde 403 (REQ-NEG-070).

### Implementation for User Story 2

- [X] T031 [US2] Implementar o CRUD de filiais em `services/tenancy/src/branches/branches.ts`:
  - endereço cifrado (`data-model.md` `tenancy_branch.address`, `tenancy_branch.contact_phone`);
  - geolocalização pelo `packages/platform/geo` em `data-model.md` `tenancy_branch.geo_point` e `data-model.md` `tenancy_branch.public_geo_point` (centróide do bairro quando oculto), atualizando `data-model.md` `tenancy_business.geo_point` sempre com `public_geo_point` da filial principal (tanto na criação quanto em `updateBranch` ao mudar endereço); a geocodificação respeita a regra de envio mínimo da T014;
  - `address_visibility` com ponto público no centróide (`data-model.md` `tenancy_branch.address_visibility`; REQ-NEG-051);
  - slug de filial único no negócio (`data-model.md` `tenancy_branch.slug`, UNIQUE `(business_id, slug)`; REQ-NEG-043 — formato e unicidade no negócio na v1.0, sem histórico/301 de filial).
- [X] T032 [US2] Implementar a clonagem em `services/tenancy/src/branches/branches.ts` (`data-model.md` `tenancy_branch.cloned_from_branch_id`), com evento `tenancy.branch.cloned.v1` para a 006 (a 007 não consome: comissão é por negócio), e o encerramento com redirecionamento 301 do link da filial encerrada para o negócio (`REQ-NEG-023`).
- [X] T033 [US2] Implementar as rotas `/v1/tenant/branches*` em `services/tenancy/src/http/business.ts`.
- [X] T034 [P] [US2] Implementar a tela P25 (Filiais: criar e clonar) em `apps/tenant-web/app/routes/branches.tsx` e o passo O02 do caminho rede, com o mapa MapLibre e tiles OpenFreeMap para marcar o ponto.
- [X] T035 [US2] Roteiro E2E da clonagem do clique até a ativação em `apps/tenant-web/e2e/branch-clone.spec.ts` (fluxo e passos mínimos); a meta de 10 min de trabalho é acompanhada pela métrica do painel da T069 (REQ-NEG-022, SC-002).

**Checkpoint**: rede com filiais e clonagem.

---

## Phase 5: User Story 3 - Slug, link e QR que nunca quebram (Priority: P1)

**Goal**: slug estável, troca só pelo Suporte com 301 permanente e sem reutilização, QR para tela e impressão com origem marcada, links universais e pré-visualização em redes sociais.

**Independent Test**: publicar, baixar e escanear o QR; trocar o slug pelo suporte e confirmar que o QR antigo continua funcionando (quickstart §3).

### Tests for User Story 3 ⚠️

- [X] T036 [P] [US3] Teste de contrato de `getQr` e `supportChangeSlug` em `services/tenancy/src/http/business.contract.test.ts`.
- [X] T037 [P] [US3] Teste de integração em `services/tenancy/src/slugs/change.int.test.ts`:
  - depois de publicado, o Proprietário não edita o slug (REQ-NEG-041);
  - o Suporte troca com justificativa e auditoria;
  - o slug antigo vira `redirect` e responde 301;
  - outro negócio não reserva o slug antigo (`data-model.md` `tenancy_slug_registry.state`, `tenancy_slug_registry.redirect_to`; SC-003);
  - slug com marca de terceiro retirado pelo Suporte fica `blocked`: não redireciona e nunca é reservado de novo (edge case).
- [X] T038 [P] [US3] Teste E2E em `apps/consumer-web/e2e/qr-and-preview.spec.ts`: o QR aponta para `?src=qr` e o link para `?src=link`; meta tags Open Graph com nome, capa e cidade (REQ-NEG-044/047).

### Implementation for User Story 3

- [X] T039 [US3] Implementar a troca pelo suporte em `services/tenancy/src/slugs/support-change.ts`, com evento `tenancy.slug.changed.v1`, purge da Cloudflare e auditoria; duas opções: "trocar" (`data-model.md` `tenancy_slug_registry.state` = `redirect` com `data-model.md` `tenancy_slug_registry.redirect_to` para o novo) e "retirar e bloquear" (`state` = `blocked`, para marca de terceiro), ambas com justificativa.
- [X] T040 [US3] Implementar o QR em `services/tenancy/src/business/qr.ts`: SVG para tela e PDF A6 para impressão com logo e nome, por negócio e por filial.
- [X] T041 [US3] Implementar as rotas `/v1/tenant/businesses/{id}/qr` e `/v1/admin/slugs/{slug}/change` em `services/tenancy/src/http/business.ts`, e a ação mínima de troca de slug no back-office em `apps/admin-web/app/routes/tenants-actions.tsx` (trocar ou retirar e bloquear, com justificativa).
- [X] T042 [P] [US3] Implementar a tela P26 (Configurações, link e QR) em `apps/tenant-web/app/routes/settings-link-qr.tsx`, com copiar link, baixar QR e mostrar visitas por origem (`getPageVisits`).
- [ ] T043 [US3] Validar que os links universais da 001 abrem o app com `/{slug}` e a web sem bloqueio pedindo instalação, num roteiro de verificação em Android registrado em `docs/ops/decisions/qr-android-005.md` (REQ-NEG-046, SC-004) *(aberta: depende de build mobile em dispositivo Android / ambiente de staging)*.

**Checkpoint**: link e QR estáveis.

---

## Phase 6: User Story 4 - Página pública do estabelecimento e publicação (Priority: P2)

**Goal**: página pública com SSR, rápida, acessível e indexável; preço oculto em saúde e sinal exibido (D48); mensagem neutra quando indisponível; visitas contadas por origem.

**Independent Test**: preencher o perfil, publicar e abrir a página no navegador e no app (quickstart §4).

### Tests for User Story 4 ⚠️

- [X] T044 [P] [US4] Teste de contrato de `getPublicBusiness` e `uploadBusinessMedia` em `services/tenancy/src/http/business.contract.test.ts`: nenhum preço na resposta quando `price_display = never` (`data-model.md` `tenancy_business.price_display`; REQ-NEG-052).
- [X] T045 [P] [US4] Teste de integração das visitas em `services/tenancy/src/public/visits.int.test.ts`: contadores no Redis por (negócio, filial, origem, dia), job de gravação em `tenancy_page_visit_daily` (`data-model.md` `tenancy_page_visit_daily.branch_key`, `data-model.md` `tenancy_page_visit_daily.source`) e origem repassada em cookie para a 009 (REQ-NEG-045, SC-006).
- [X] T046 [P] [US4] Testes de Lighthouse CI (LCP < 2,5 s no perfil 4G) e axe AA em `apps/consumer-web/e2e/public-page.spec.ts` e `apps/consumer-web/lighthouserc.json`, mais a mensagem neutra para negócio despublicado e tenant suspenso com 200 e `noindex`, e redirecionamento 301 para filial encerrada (REQ-NEG-023/053/054/055, SC-005).

### Implementation for User Story 4

- [X] T047 [US4] Implementar `GET /v1/public/{slug}` e `POST /v1/public/{slug}/visits` em `services/tenancy/src/public/business.ts` e `services/tenancy/src/http/business.ts`, com dados públicos, filiais com endereço ou bairro, horários, `price_display`, `payment_mode` derivado de `kyc_approved` (`on_site_only` vs `online_and_on_site`; REQ-NEG-016) e redirecionamento 301 para filial encerrada (REQ-NEG-023).
- [X] T048 [US4] Implementar o sinal do consumidor em saúde (`[D48]`, DF v0.9; REQ-NEG-057) em `services/tenancy/src/business/health-deposit.ts`:
  - faixa em `tenancy_setting` (`data-model.md` `tenancy_setting.setting_key` = `health_deposit_range`, `data-model.md` `tenancy_setting.value` com `min_cents <= max_cents`), sem semente e sem padrão no código; rotas `getHealthDepositRange` e `setHealthDepositRange` (SRE, justificativa, auditoria) e tela do back-office em `apps/admin-web/app/routes/tenants-actions.tsx`;
  - valor do negócio dentro da faixa (`data-model.md` `tenancy_business.health_deposit_cents` >= 1 ou `NULL`, `data-model.md` `tenancy_business.health_deposit_currency` = `BRL`), editável **somente pelo Proprietário** (nunca em `support_session`, CONST V) só em vertical de saúde; sem faixa configurada, o campo não aparece e o sinal não se aplica;
  - exibição do valor do sinal em `getPublicBusiness` (nunca o preço), com o texto de abatimento e estorno; se o back-office alterar a faixa e o valor salvo ficar fora dela, a exibição pública retorna `health_deposit = null` até o Proprietário ajustar;
  - nenhum valor numérico no código, no contrato ou nos dados de exemplo; os testes configuram a faixa no próprio teste;
  - cobrança, estorno, retenção, fee e repasse ficam nas specs 010, 012 e 018.
- [X] T049 [US4] Implementar o envio de logo, capa e fotos em `services/tenancy/src/business/media.ts` (`packages/platform/media`) e o purge da Cloudflare ao publicar ou editar.
- [X] T050 [US4] Implementar a contagem de visitas no SSR (`recordPageVisit`, gravando `data-model.md` `tenancy_page_visit_daily.branch_key` e `data-model.md` `tenancy_page_visit_daily.source`) e o job horário `page-visits-flush` em `services/tenancy/src/public/visits.ts`.
- [X] T051 [P] [US4] Implementar a página W04/W07 com SSR na rota que já existe `apps/consumer-web/app/routes/public-slug.tsx` (e a da filial), lendo `GET /v1/public/{slug}`: cache `s-maxage=60, stale-while-revalidate`, mapa, meta tags e página neutra.
- [X] T052 [P] [US4] Implementar a página C04 no app em `apps/consumer-mobile/app/[slug]/` (`index.tsx` e `[branch].tsx`), incluindo registro de visitas (`recordPageVisit`) por origem (`link`/`qr`) e propagação para o agendamento (REQ-NEG-045, SC-006).

**Checkpoint**: página pública no ar com as metas de desempenho e acessibilidade.

---

## Phase 7: User Story 5 - Horário de funcionamento e exceções (Priority: P2)

**Goal**: horário semanal por filial em hora local mais fuso, exceções por data, feriados sugeridos, mudança que nunca cancela agendamento, e publicação do horário para a 008.

**Independent Test**: configurar segunda a sábado com almoço e um feriado e conferir o calendário da filial (quickstart §5).

### Tests for User Story 5 ⚠️

- [X] T053 [P] [US5] Teste de contrato de `getOpeningHours`, `setOpeningHours` e `getHolidaySuggestions` em `services/tenancy/src/http/business.contract.test.ts`.
- [X] T054 [P] [US5] Teste de integração em `services/tenancy/src/hours/hours.int.test.ts`:
  - intervalos sem sobreposição (`data-model.md` `tenancy_opening_hours.start_local`, `tenancy_opening_hours.end_local`);
  - exceção prevalece sobre o horário semanal (`data-model.md` `tenancy_hours_exception.kind`, `tenancy_hours_exception.confirmed`);
  - filial em `America/Manaus` mostrada no próprio fuso;
  - mudança com agendamentos fora do novo horário informa a contagem (ou "não disponível" antes da 009) e não cancela nada (REQ-NEG-030/031/032, SC-008).

### Implementation for User Story 5

- [X] T055 [US5] Implementar o horário e as exceções em `services/tenancy/src/hours/hours.ts` (`data-model.md` `tenancy_opening_hours.weekday`, `tenancy_opening_hours.start_local`, `tenancy_opening_hours.end_local`, `tenancy_hours_exception.kind`, `tenancy_hours_exception.confirmed`), com evento `tenancy.branch.hours_changed.v1` e o contrato de leitura para a 008 (REQ-NEG-033).
- [X] T056 [US5] Implementar a sugestão de feriados nacionais, estaduais e municipais com `date-holidays` em `services/tenancy/src/hours/holidays.ts`, com a origem gravada em `data-model.md` `tenancy_hours_exception.source`.
- [X] T057 [US5] Implementar as rotas `/v1/tenant/branches/{id}/opening-hours` e `/holiday-suggestions` em `services/tenancy/src/http/business.ts`, editáveis pelo Gerente da filial.
- [X] T058 [P] [US5] Implementar a tela P18 (Horário de funcionamento) em `apps/tenant-web/app/routes/hours.tsx` e o passo O04 (parte do horário de funcionamento).

**Checkpoint**: horário por filial publicado para a agenda.

---

## Phase 8: User Story 6 - Dados cadastrais do Cliente e aceite dos termos (Priority: P2)

**Goal**: Cliente PF ou PJ com documento validado e cifrado, consulta de CNPJ, endereço fiscal e aceite de termos com evidência. Uma versão nova dos termos bloqueia o painel até ser aceita.

**Independent Test**: cadastrar um negócio PF e um PJ, aceitar os termos e conferir o registro do aceite (quickstart §6).

### Tests for User Story 6 ⚠️

- [X] T059 [P] [US6] Teste de contrato de `getClientProfile` (documento mascarado, nunca em claro), `upsertClientProfile`, `lookupCnpj`, `getCurrentTerms` e `acceptTerms` em `services/tenancy/src/http/business.contract.test.ts`.
- [X] T060 [P] [US6] Teste de integração em `services/tenancy/src/client-profile/profile.int.test.ts`:
  - CPF e CNPJ por dígito verificador, cifrados e com HMAC (`data-model.md` `tenancy_client_profile.document`, `tenancy_client_profile.person_type`, `tenancy_client_profile.fiscal_address`);
  - o CPF nunca é enviado a serviço externo;
  - aceite com hash, versão, IP, aparelho e horário (SC-007);
  - versão nova dos termos faz qualquer rota do painel, exceto a de aceite, responder `tenancy.terms_acceptance_required`.

### Implementation for User Story 6

- [X] T061 [US6] Implementar o perfil do Cliente em `services/tenancy/src/client-profile/profile.ts` (`data-model.md` `tenancy_client_profile.person_type`, `tenancy_client_profile.document`, `tenancy_client_profile.fiscal_address`): só o Proprietário edita, com auditoria; recebedor por negócio (`data-model.md` `tenancy_business.payee_level`; REQ-NEG-063).
- [X] T062 [US6] Implementar a consulta de CNPJ pela BrasilAPI, com confirmação, em `services/tenancy/src/client-profile/cnpj.ts`.
- [X] T063 [US6] Implementar o bloqueio por versão nova dos termos no gateway em `services/gateway/src/plugins/terms-gate.ts`.
- [X] T064 [US6] Implementar as rotas `/v1/tenant/client-profile`, `/v1/tenant/cnpj-lookup/{cnpj}` e `/v1/tenant/terms` em `services/tenancy/src/http/business.ts`.
- [X] T065 [P] [US6] Implementar no `tenant-web` a tela de dados cadastrais e a tela de aceite dos termos, com o texto deixando claro que a Koovela intermedeia e não executa o serviço, em `apps/tenant-web/app/routes/settings-client-profile.tsx` e `apps/tenant-web/app/routes/terms.tsx` (REQ-NEG-062).

**Checkpoint**: cadastro fiscal e aceite com evidência.

---

## Phase 9: Polish & Cross-Cutting Concerns

- [X] T066 [P] Registrar os casos de isolamento das rotas desta spec em `services/tenancy/src/business.isolation.cases.ts` (verificados em `services/tenancy/src/business.isolation.int.test.ts`): negócio, filial, horário, perfil e visitas de outro tenant respondem 404.
- [X] T067 [P] Adicionar `pnpm test:pii` para `tenancy_client_profile` e `tenancy_branch`, e confirmar que nenhum evento ou log leva endereço, telefone ou documento, em `services/tenancy/src/__tests__/pii.int.test.ts`.
- [X] T068 [P] Cadastrar a flag de liberação `tenancy.business_onboarding` (`release`, `client: true`, dono `tenancy`, `remove_by`) em `packages/contracts/flags/flags.yaml` e rodar `pnpm flags:generate`; testes com a flag ligada e desligada (`withFlag(…, [true, false])`), cobrindo o onboarding e a página pública, em `services/tenancy/src/__tests__/release-flag.test.ts` e `services/gateway/src/plugins/flags.test.ts` (REQ-FLG-012/013; o `pnpm flags:check` do PR exige).
- [X] T069 [P] Painel Grafana "Onboarding e páginas" em `infra/observability/grafana/dashboards/onboarding.json`: funil do onboarding, tempo até a publicação, tempo de abrir filial por clonagem (meta de 10 min de trabalho, SC-002), visitas por origem, fila do Nominatim, atraso do relay por tenant e LCP real.
- [X] T070 Escrever os runbooks `docs/ops/runbooks/{troca-de-slug,geocodificacao-falhou}.md` e a lista de telas sem protótipo em `docs/design/telas-sem-prototipo-005.md`; registrar em `docs/legal/operadores.md` os terceiros que recebem dados (Nominatim/OSM: endereço sem complemento; OpenFreeMap: IP do visitante ao baixar o mapa; BrasilAPI: só CEP e CNPJ) para a política de privacidade.
- [ ] T071 Executar o [quickstart.md](./quickstart.md) inteiro em staging e registrar o resultado em `docs/ops/decisions/validacao-005.md` *(aberta: depende de deploy em staging)*.
- [X] T072 [P] Gravar o canal de aquisição no cadastro do tenant (`data-model.md` `tenancy_client_profile.acquisition_channel`, `acquisition_ref` por UTM ou código de parceiro da 038) em `services/tenancy/src/onboarding/acquisition.ts` e incluí-lo no evento de criação do cliente, para o CAC por canal do BI (023) (REQ-NEG-017).
- [X] T073 [P] Incluir a acessibilidade declarada da filial (`data-model.md` `tenancy_branch.accessibility`) no cadastro da filial (P25) e nos eventos de filial (`tenancy.branch.created.v1`, `tenancy.branch.state_changed.v1`, `tenancy.branch.updated.v1`), para o filtro da vitrine (024), em `services/tenancy/src/branches/accessibility.ts` (REQ-NEG-024).

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (1)** → **Foundational (2)** → histórias.
- **US1** (autônomo) depende da fase 2.
- **US2** (rede) depende da fase 2. Usa a orquestração de US1 no caminho rede (T023).
- **US3** (slug e QR) depende de US1 (publicação ativa o slug).
- **US4** (página pública) depende de US1 (negócio publicado). Pode correr em paralelo com US2 e US3.
- **US5** (horário) depende de US2 (filiais). Pode correr em paralelo com US4.
- **US6** (cadastro e termos) depende da fase 2 (T016). Pode correr em paralelo com US2.
- **Polish** vem depois das histórias.

### Within Each User Story

- Testes primeiro (falhando) → domínio → rotas → telas → medições.

### Parallel Opportunities

- Fase 1: T002–T005.
- Fase 2: testes T006–T009; T014 e T015 em paralelo com T010–T013; T074 depois de T011.
- Depois de US1: US2, US3, US4 e US6 em paralelo; US5 depois de US2.
- As telas marcadas com [P] rodam em paralelo dentro de cada história.

---

## Parallel Example: User Story 4

```bash
# Testes primeiro, juntos:
Task: "T044 contrato público em services/tenancy/src/http/public.contract.test.ts"
Task: "T045 visitas em services/tenancy/src/public/visits.int.test.ts"
Task: "T046 Lighthouse e axe em apps/consumer-web/e2e/public-page.spec.ts"

# Páginas juntas:
Task: "T051 consumer-web public-slug.tsx"
Task: "T052 consumer-mobile [slug]/index.tsx"
```

---

## Implementation Strategy

### MVP First (US1)

1. Fases 1 e 2.
2. US1: autônomo até o link publicado.
3. **Parar e validar** com o quickstart §1.

### Incremental Delivery

1. US1 → US3 (link e QR estáveis) → US4 (página pública com metas).
2. US2 → US5 (rede e horários).
3. US6 → Polish.

### Observação para um desenvolvedor

Ordem sugerida: Fase 1 → Fase 2 → US1 → US3 → US4 → US2 → US5 → US6 → Polish.

---

## Notes

- REQ-NEG-021 e T032 corrigidas pelo `/speckit-analyze` da 007 (2026-11-26): a clonagem não copia regras de comissão.
- T009/T015 ajustadas pelo `/speckit-analyze` da 006 (2026-11-26): remoção de metadados das fotos.
- [P] = arquivos diferentes, sem dependência pendente.
- Cada tarefa cita o REQ-NEG que atende. Campos com restrição citam `data-model.md` e o campo.
- Endereço, telefone e documento nunca vão para evento ou log. O CPF nunca sai para serviço externo.
- Preço nunca aparece em saúde; todas as superfícies leem `price_display`.
- Commit por tarefa ou grupo lógico, em branch `005-negocio-filiais-onboarding`, por PR.
- T073 acrescentada na análise da 024 (2026-11-27): acessibilidade da filial.
- T072 acrescentada na análise da 023 (2026-11-27): canal de aquisição do tenant.
- Análise da 005 (2026-11-29):
  - C1: o cadastro de conta de equipe pela própria pessoa vem de uma correção da 003, integrada antes (pré-requisito);
  - H1: outbox e inbox no schema do tenant e relay por tenant (T011, T074; research R14), no lugar da `tenancy_audit_outbox`;
  - H2: página pública em `GET /v1/public/{slug}`;
  - H3: reserva de slug antes do negócio, com limpeza das órfãs (T013);
  - H4: `tenancy_setting` no lugar de `platform_setting` (agora com a faixa do sinal de saúde);
  - H5: os números propostos para a taxa de saúde não tinham origem e saíram; em 2026-11-30 o DF v0.9 reescreveu a `[D48]` como sinal do consumidor em saúde, e a T048 passou a implementar só a faixa, o valor do negócio e a exibição;
  - M3: `listBranches`, `getPageVisits`, faixa do sinal de saúde e troca de slug no back-office;
  - M4: a flag de liberação entra na T068;
  - M5: os cenários de auditoria entram na T004;
  - M6: os 10 minutos da clonagem são medidos pela métrica do painel (T069); a T035 confere o fluxo;
  - L1: caminhos ajustados para `apps/*/app/routes/`;
  - L3: os termos reservados são mantidos por seed e migração na v1.0, e a tela fica para a 021.
