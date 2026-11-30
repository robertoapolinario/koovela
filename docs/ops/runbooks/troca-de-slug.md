# Troca de slug publicado (spec 005; REQ-NEG-041/042; SC-003)

**Quando**: o Proprietário pede ao Suporte para trocar o endereço `koovela.com/{slug}` de um negócio já
publicado, ou há denúncia de uso de marca de terceiro ou de termo ofensivo.

Depois de publicado, o slug só muda por aqui: o painel recusa (`tenancy.slug_locked`).

## Trocar (o antigo redireciona para sempre)

1. Back-office → **Troca de slug** (`admin.koovela.com/slug-change`), ou `POST /v1/admin/slugs/{slug}/change`.
2. Informe o slug atual, o novo e a justificativa (chamado, quem pediu). A justificativa vai para a trilha.
3. Deixe **"retirar e bloquear"** desmarcado. O antigo vira `redirect`: `koovela.com/{antigo}` responde 301
   para o novo, e os QR codes impressos continuam funcionando.

## Retirar e bloquear (marca de terceiro, ofensa)

- Marque **"retirar e bloquear"**. O antigo vira `blocked`: responde 404, não redireciona e nunca mais
  é reservado por ninguém. O negócio passa a usar o novo slug.

## Conferir

- `curl -sI https://koovela.com/{antigo}` → `301` com `location` no novo (ou 404 se bloqueado), em até
  5 min (cache do gateway) e 60 s (cache da Cloudflare, já purgado).
- Trilha de auditoria (G10): ação `slug.change_by_support` com a justificativa.
- Um slug `redirect` ou `blocked` nunca volta: não existe operação para liberar.
