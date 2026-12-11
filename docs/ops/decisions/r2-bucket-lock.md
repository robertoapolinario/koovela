# R2 com bucket lock para os selos da trilha de auditoria (spec 004, T026)

**Data**: 2026-11-29 (confirmado em staging em 2026-12-11) · **Situação**: adotado e confirmado no plano gratuito

## O que foi verificado

- O Cloudflare R2 tem **bucket locks** desde 2025-03-06: regras por bucket (ou prefixo) que impedem apagar e
  sobrescrever objetos por um prazo, até uma data ou sem prazo; valem também para objetos já existentes;
  têm precedência sobre as regras de ciclo de vida; o bucket não pode ser esvaziado enquanto houver regra.
  Configuração pelo painel, pelo `wrangler r2 bucket lock add`, pela API e pelo provider Terraform
  (`cloudflare_r2_bucket_lock`).
- **Confirmação em staging (2026-12-11)**: no plano gratuito do Cloudflare R2, o bucket
  `koovela-audit-seals-staging` aceitou e ativou a regra de Bucket Lock `selos-5-anos` (`1825 day(s)`,
  `Enabled`), e o bucket separado `koovela-audit-exports-staging` ficou com regra de ciclo de vida de `1` dia.
  O comando `audit verify` gravou com sucesso os selos `seals/staging/2026-12-10.json` e
  `seals/staging/2026-12-11.json`, e a exportação em `G10` gerou `.csv` e `-prova.json` (SHA-256 + RFC 8785).

Fontes: <https://developers.cloudflare.com/r2/buckets/bucket-locks/> ·
<https://developers.cloudflare.com/changelog/post/2025-03-06-r2-bucket-locks/>

## Como a Koovela usa

- A trava é **do bucket**, não o Object Lock por objeto da API S3: o `backoffice` só faz `PutObject`
  (`services/backoffice/src/audit/seal-writer.ts`) e a regra `selos-5-anos` do bucket garante a imutabilidade.
- Bucket `koovela-audit-seals-<ambiente>` com trava de 5 anos; exportações em `koovela-audit-exports-<ambiente>`,
  separado, apagadas pelo ciclo de vida em 24 h (`infra/tofu/modules/cloudflare-r2-audit`).
- Em dev e nos testes, o versitygw faz o papel do R2, com object lock COMPLIANCE de 5 anos no bucket.
- Custo: um selo por dia (alguns KB) e exportações que vivem 24 h; entram na cota de 10 GB do R2 já
  acompanhada pela métrica de uso gratuito da 001 (T086 da 001).

## Se o bucket lock não estiver no plano gratuito

Segundo destino imutável e gratuito, já previsto no plano: o selo do dia publicado também como asset de
release de um repositório **público e separado** do código (só hashes, nenhum dado pessoal), com a
proteção de tags do GitHub. Decidir com o Roberto antes de ativar.
