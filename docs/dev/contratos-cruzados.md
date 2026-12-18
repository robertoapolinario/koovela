# Contratos cruzados

Contratos de um domínio que outras specs reaproveitam, com o que pode mudar e o que não pode.

## Série recorrente (spec 013)

Origem: REQ-SER-052 (CONST VII, D41). Quem vai reaproveitar: as aulas recorrentes da fase 3 (spec 034).

Contratos:

- `packages/contracts/openapi/series.openapi.yaml` (HTTP);
- `packages/contracts/asyncapi/series-events.asyncapi.yaml` (eventos em `scheduling.events`).

O que a 034 reaproveita sem mudar:

- a regra (`frequency`, `month_position`, `ends`, `after_n`, `on_date`), expandida por
  `@koovela/domain-recurrence` no fuso da filial;
- as ocorrências numeradas (`sequence`), com os estados `planned`, `materialized`, `in_conflict` e
  `skipped`, e a janela de 4 futuras;
- o alcance explícito das mudanças (`this`, `this_and_following`, `whole_series`), com uma versão nova
  da regra a cada "esta e as próximas";
- o ciclo de vida (`active`, `paused`, `paused_for_no_shows`, `awaiting_payment`, `ended`) e os
  comandos `pause`, `resume`, `end` e `transfer-professional`;
- os eventos `scheduling.series.*.v1` e `scheduling.series_occurrence.*.v1`, sem PII (só ids, estado e
  alcance).

Extensões futuras, aditivas e opcionais (o que existe hoje continua valendo):

| Campo | Hoje | Extensão prevista |
|---|---|---|
| `kind` (eventos) | sempre `service`; o contrato já aceita `lesson` | `lesson` para a aula recorrente |
| `item_kind` | `service` ou `combo` | `lesson` |
| `subject_id` | não existe; a série é do consumidor (`consumer_id`) | turma ou aluno, quando a série não for de uma pessoa só |

Regras para estender:

- campo novo entra como opcional, com valor padrão que reproduz o comportamento atual;
- nenhum estado ou evento existente muda de sentido; estado novo entra com evento `.v1` próprio;
- a mudança passa pela checagem de contratos (`pnpm contracts:check`) e cita a spec que a pede.
