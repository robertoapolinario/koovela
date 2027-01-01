# Runbook: ligar o push nos apps e no navegador (spec 011)

O código registra o aparelho e envia. Sem as credenciais abaixo, nada quebra: os avisos seguem por SMS, e-mail e central.
Valores secretos entram só no Vault, nunca no repositório, em issue ou em conversa.

## Apps (Android e iOS)
1. No Expo, criar um projeto para cada app e cadastrar neles a chave do Firebase (Android, `com.koovela.app` e `com.koovela.pro`) e a chave APNs (iOS, depende da conta Apple: `apple-pendente.md`).
2. No app Android, o arquivo `google-services.json` do Firebase precisa estar no build (`android.googleServicesFile` em `app.config.ts`).
3. No GitHub, gravar as variáveis (não são segredo) `EAS_PROJECT_ID_APP` e `EAS_PROJECT_ID_PRO`, usadas pelo workflow `mobile`.
4. Entregar `EXPO_ACCESS_TOKEN` ao processo `workers` pelo Vault, como os demais segredos.

## Navegador
1. Gerar o par VAPID e guardar `VAPID_PRIVATE_KEY` e `VAPID_PUBLIC_KEY` para o processo `workers`.
2. Gravar a mesma chave pública na variável `VAPID_PUBLIC_KEY` do GitHub: ela entra no build do `consumer-web`. Sem ela, o botão da central não aparece.

## Conferir
Entrar no app, aceitar a pergunta do sistema, criar um agendamento e ver o aviso chegar. Em `notification_delivery`, a linha tem `channel = 'push'` e `state = 'sent'`.
