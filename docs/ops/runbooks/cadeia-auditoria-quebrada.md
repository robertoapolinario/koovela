# Cadeia da trilha de auditoria quebrada (spec 004; REQ-AUD-011/012)

**Gatilho**: alerta crítico `AuditChainBroken`, evento `backoffice.audit_chain.broken.v1` ou
`pnpm koovela audit verify --date <dia>` saindo com "cadeia quebrada em …: primeiro registro inconsistente seq=N".

Trate como **incidente de segurança**: alguém com acesso direto ao banco alterou, removeu ou reordenou registros
da trilha. Os serviços só têm `INSERT`/`SELECT` nela (REQ-AUD-010), então o caminho foi uma credencial
administrativa (root, migrador) ou o próprio host de dados.

## Primeiros 30 minutos

1. **Não corrija a tabela.** Qualquer `UPDATE` agora destrói a evidência.
2. Anote o dia e o `seq` apontados. Confira o motivo: `hash_mismatch` (conteúdo alterado), `prev_mismatch`
   (encadeamento trocado) ou `seq_gap` (registro removido).
3. Compare com o **selo externo** do dia anterior (`GET /v1/admin/audit/seals` → `external_uri`, no R2 com
   bucket lock): ele prova até onde a cadeia estava íntegra e não pode ter sido alterado.
4. Preserve as provas: snapshot do volume do MySQL no host de dados e cópia dos binlogs do intervalo
   (o backup da 001 também tem a trilha, com o mesmo RPO).
5. Revogue e gire as credenciais administrativas do MySQL (`rotacao-de-segredos.md`) e revise quem teve
   acesso ao túnel do host de dados no período (logs do Cloudflare Access).

## Reconstruir

- Os registros de origem continuam nos outboxes dos domínios (`<domínio>_outbox`, canal `audit.records`) e nos
  backups. Com o incidente aberto, restaure a faixa afetada a partir do backup num espaço separado
  (`restaurar-tenant.md` como modelo) e compare registro a registro.
- Registre a decisão em `docs/ops/decisions/` antes de qualquer reescrita, com o selo como referência.

## Comunicar

- Encarregado de dados (DPO) e Roberto, no mesmo dia. Se houver dado pessoal envolvido, avalie a comunicação
  à ANPD e aos titulares (spec 022).
