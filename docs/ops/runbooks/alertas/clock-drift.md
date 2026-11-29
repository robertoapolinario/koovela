# ClockDriftAboveOneSecond / ClockNotSynchronised — relógio do host fora de sincronia

**Severidade**: aviso · **Fonte**: `infra/observability/alerts/clock.yml` (spec 004, research R13)

## O que significa

O relógio de um host está mais de 1 segundo diferente da referência NTP, ou o `chrony` está sem
sincronizar há 15 minutos. A ordem oficial da trilha de auditoria é o `seq`, então a cadeia não quebra,
mas o horário gravado nos registros (`occurred_at`) e nos selos fica impreciso.

## Primeiros 10 minutos

1. No host (pelo túnel): `chronyc tracking` e `chronyc sources -v`. Veja o *offset* e se há fonte alcançável.
2. Sem fonte alcançável: confira a saída UDP 123 (regras de rede da OCI) e o `/etc/chrony/conf.d/10-koovela.conf`.
3. Corrija o salto com `chronyc makestep` e confirme `node_timex_offset_seconds` abaixo de 1 s no Grafana.

## Resolver e registrar

- Anote no incidente o intervalo afetado: registros da trilha nesse período têm horário impreciso (a ordem continua a do `seq`).
- Se a deriva passou de minutos, avise o SRE responsável pela trilha para conferir os selos do dia.
