# Data Model: Negócio, filiais e onboarding (005)

**Data**: 2026-11-25 · **Spec**: [spec.md](./spec.md)

Dono: `tenancy`. Tabelas no schema do tenant `t_<hex32>` com prefixo `tenancy_`, salvo indicação. UUIDv7 em `BINARY(16)`; instantes `DATETIME(6)` UTC; dinheiro em centavos `BIGINT` + `currency CHAR(3)`. 🔒 cifrado por campo, 🔎 com HMAC de busca.

---

## 1. Schema do tenant

### `tenancy_client_profile` (uma linha por tenant)

| Coluna | Regra |
|---|---|
| `tenant_id` | PK |
| `person_type` | `individual` \| `company` |
| `document` | 🔒 🔎 CPF ou CNPJ, dígito verificador |
| `legal_name`, `trade_name` | Razão social ou nome; nome fantasia |
| `fiscal_address` | 🔒 JSON (CEP, rua, número, complemento, bairro, cidade, UF) |
| `onboarding_path` | `solo` \| `network` |
| `acquisition_channel` | `organic` \| `qr_link` \| `partner` \| `sales` \| `paid_ads` \| `other`; `acquisition_ref` (UTM ou código de parceiro da 038), gravado no cadastro (análise da 023) |
| `created_at`, `updated_at` | — |

### `tenancy_business`

| Coluna | Regra |
|---|---|
| `business_id` | PK |
| `name` | 1 a 80 caracteres |
| `vertical_code` | FK lógica para `tenancy_vertical` (global) |
| `slug` | Cópia do slug ativo (fonte da verdade no registro global) |
| `description` | Até 1.000 caracteres |
| `logo_media_id`, `cover_media_id` | Mídia em `cdn.koovela.com` |
| `geo_point` | `geo_lat`, `geo_lng` (principal, copiada do `public_geo_point` da filial principal — centróide do bairro se oculta) |
| `price_display` | `public` \| `never` (copiado da vertical) |
| `health_deposit_cents`, `health_deposit_currency` | Só saúde (`[D48]`, DF v0.9): valor do sinal (`>= 1` centavo) definido pelo negócio dentro da faixa de `tenancy_setting.health_deposit_range`; NULL = sem sinal (também inativo na exibição se ficar fora após mudança da faixa); `BIGINT` em centavos + `BRL` |
| `payee_level` | `business` (padrão, `[D49]`) \| `branch` (futuro) |
| `state` | `draft` → `published` ↔ `unpublished` |
| `published_at` | — |

### `tenancy_branch`

| Coluna | Regra |
|---|---|
| `branch_id` | PK |
| `business_id` | FK |
| `name` | — |
| `address` | 🔒 JSON |
| `geo_point` | Real; `public_geo_point` = centróide do bairro quando oculto |
| `address_visibility` | `full` \| `neighborhood` |
| `accessibility` | Lista declarada (`step_free_access` \| `accessible_restroom` \| `parking` \| `elevator`), vai no evento da filial para a vitrine (024) |
| `contact_phone` | 🔒 |
| `timezone` | IANA, padrão `America/Sao_Paulo` |
| `slug` | Opcional; UNIQUE dentro do negócio |
| `state` | `draft` → `active` ↔ `paused` · `active`/`paused` → `closed` (sem agendamentos futuros) |
| `cloned_from_branch_id` | NULL ou origem |

### `tenancy_opening_hours`

`branch_id`, `weekday` (1–7), `start_local` (`TIME`), `end_local` (`TIME`); PK `(branch_id, weekday, start_local)`; intervalos sem sobreposição no mesmo dia.

### `tenancy_hours_exception`

`exception_id`, `branch_id`, `date` (local), `kind` (`closed` \| `special_hours`), `intervals` (JSON de pares locais), `source` (`suggested_holiday` \| `manual`), `holiday_code`, `confirmed` (bool).

### `tenancy_terms_acceptance` (append-only)

`acceptance_id`, `document_type` (`terms` \| `privacy`), `version`, `document_sha256`, `person_id`, `ip`, `device`, `accepted_at`.

### `tenancy_onboarding_progress`

`tenant_id`, `path`, `steps` (JSON: `{ account, business, branches, services, hours_team, payee_kyc_nfse } → done | pending | optional`), `current_step`, `updated_at`.

### `tenancy_publication_readiness`

`business_id` (PK), `terms_ok`, `has_published_service`, `has_professional_with_hours`, `kyc_approved`, `subscription_state`, `updated_at`. Publicar exige os três primeiros.

### `tenancy_page_visit_daily`

`business_id`, `branch_key` (`branch_id` ou `0x00…00` quando é a página do negócio — não nulo para compor a PK no MySQL), `source` (`link` \| `qr` \| `direct`), `date`, `visits`. PK `(business_id, branch_key, source, date)`.

### `tenancy_outbox` e `tenancy_inbox`

Outbox e inbox do `tenancy` **dentro do schema do tenant** (`createOutboxTables` da 001), criados pela migração de tenant. Eventos de domínio e registros de auditoria (`audit.record(trx, 'tenancy', …)` da 004, canal `audit.records`) são gravados na mesma transação do estado, sem sair do schema do tenant; um relay percorre os tenants ativos (análise de 2026-11-29, H1). Substitui a `tenancy_audit_outbox`, que contradizia a 004.

## 2. Espaço global `koovela_platform` (dono `tenancy`)

### `tenancy_slug_registry`

| Coluna | Regra |
|---|---|
| `slug` | PK (UNIQUE global) |
| `kind` | `business` (filial é única só dentro do negócio e não usa este registro) |
| `tenant_id`, `business_id` | — |
| `state` | `reserved` \| `active` \| `redirect` \| `blocked` |
| `redirect_to` | Slug atual quando `redirect` |
| `changed_by`, `change_reason`, `changed_at` | Troca pelo Suporte |
| `reserved_at` | Quando foi reservado; reserva `reserved` sem negócio criado depois de 30 min é apagada por um job (só `reserved`; `active`, `redirect` e `blocked` nunca) |

Um slug com estado `redirect` ou `blocked` nunca volta a `reserved` para outro negócio (REQ-NEG-042).

### `tenancy_reserved_term`

`term` (PK), `kind` (`route` \| `offensive` \| `trademark`), `added_by`, `added_at`.

### `tenancy_vertical`

`vertical_code` (PK), `cluster` (`A` \| `B` \| fases 2 e 3), `category`, `vocabulary` (JSON: `customer_label`, `appointment_label`…), `default_fields` (JSON), `price_display` (`public` \| `never`), `health_restrictions` (bool), `phase`, `enabled`.

### `tenancy_terms_document`

`document_type`, `version`, `url`, `sha256`, `effective_at`; PK `(document_type, version)`.

### `tenancy_setting` (chave `health_deposit_range`)

`setting_key` (PK), `value` (JSON), `version`, `updated_by`, `updated_at`. `health_deposit_range` = `{ min_cents, max_cents, currency }` (`min_cents <= max_cents`) da `[D48]` (DF v0.9), editado no back-office pelo SRE com justificativa e auditoria. **Sem semente e sem padrão no código**: os limites estão pendentes da `[PEN-08]`, e sem a chave o sinal não se aplica. O percentual do fee da Koovela sobre o sinal retido não fica aqui: é da 012/018.

## 3. `koovela_projections.tenancy_business_slug` (dono `tenancy`, alimentada por evento; já criada pela 003 em `services/tenancy/migrations/0004_business_slug_projection.ts`)

`slug` (PK), `tenant_id`, `business_id`, `state`, `redirect_to`, `updated_at`. Lida pelo gateway (cache Redis `slug:{slug}`, TTL 5 min, invalidado por evento).

## 4. Estados

| Entidade | Transições |
|---|---|
| Negócio | `draft` → `published` (exige prontidão) · `published` ↔ `unpublished` · encerrar a última filial ativa → `unpublished` |
| Filial | `draft` → `active` ↔ `paused` · `active`/`paused` → `closed` (sem agendamentos futuros; link redireciona para o negócio) |
| Slug | `reserved` → `active` → `redirect` · qualquer → `blocked` |
