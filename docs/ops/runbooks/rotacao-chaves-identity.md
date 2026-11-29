# Rotação das chaves do identity (spec 003; research R5/R9)

Chaves envolvidas, todas no OCI Vault, entregues como Docker secret (ver `rotacao-de-segredos.md`):

| Chave | Uso | Pode girar sem migração? |
|---|---|---|
| `JWT_SIGNING_KEY_REF` + `JWT_KID` | assinatura Ed25519 dos JWT de acesso | Sim (JWKS publica a atual e a anterior) |
| `CRYPTO_KEK_REF` | KEK que cifra as chaves de dados por campo | Sim (rewrap das DEKs) |
| `HMAC_KEY_PHONE`, `HMAC_KEY_EMAIL`, `HMAC_KEY_CPF` | busca por celular/e-mail/CPF | **Não** sem recalcular os HMAC |
| `HMAC_KEY_OTP` | HMAC dos códigos OTP (vida de minutos) | Sim, a qualquer hora |

**Quando**: a cada 6 meses, na saída de pessoa com acesso ao Vault e imediatamente em suspeita de vazamento.

## Chave de assinatura dos JWT

1. Gere o par novo: `openssl genpkey -algorithm ed25519 | base64 -w0` (fora do repositório).
2. Crie a nova versão do segredo `JWT_SIGNING_KEY_REF` e troque `JWT_KID` (ex.: `k1` → `k2`).
3. Propague (`koovela-secrets.service`). O JWKS passa a publicar `k2` e mantém `k1` até o fim da vida dos tokens de
   acesso (15 min). Confira `GET /v1/internal/identity/jwks`.
4. Depois de 15 min, remova a chave anterior do JWKS. Suspeita de vazamento: não espere, revogue as sessões ativas
   (os refresh continuam válidos e emitem tokens com a chave nova).

## KEK da cifra por campo

1. Crie a nova versão do `CRYPTO_KEK_REF` no Vault mantendo a anterior disponível.
2. Gere a nova versão da DEK com `rotate` (`@koovela/platform-crypto`, `keys.ts`) e deixe o job em lote do
   `workers` (`rotation.ts`, reencrypt) reescrever os valores antigos, em janela calma. **Pendente**: ainda não há
   comando de CLI para disparar a rotação; até existir, é feita por um SRE com o script do pacote.
3. Confira os testes de leitura (`/v1/health` e um login sintético) e desative a versão anterior da KEK.

## HMAC de busca

Girar `HMAC_KEY_PHONE/EMAIL/CPF` exige recalcular os índices a partir do dado cifrado. É uma migração planejada
(decisão em `docs/ops/decisions/`), não uma rotação de rotina. Em vazamento, trate como incidente de dados pessoais
(acione o encarregado, spec 022).

## Registro

Copie `docs/ops/secret-rotations/_modelo.md` e registre só os **nomes** girados.
