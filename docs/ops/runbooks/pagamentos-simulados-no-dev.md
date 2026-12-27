# Ligar pagamentos simulados no dev (D63)

**Quando**: uma vez, para homologar no dev as specs que dependem de pagamento. O provedor simulado só aceita dados
sintéticos e nunca vale em produção. O `cloud-init` só roda na criação do host, por isso os passos 3 e 5 são manuais.

**A ordem importa**: o `app-host.yml` só pode pedir os segredos novos depois que eles existirem no host. Antes disso,
o deploy do dev falharia por falta dos arquivos.

1. **Aplicar o OpenTofu** em `infra/tofu/envs/dev`. O plano deve mostrar só três segredos novos no Vault:
   `mysql_password_payments`, `payments_service_token` e `psp_webhook_secret`. Se mostrar troca de host, pare.
2. **Preencher os três segredos** no Vault, cada um com `openssl rand -base64 32` (ver `rotacao-de-segredos.md`).
3. **No `dev-hml-01`**, acrescentar a `/etc/koovela/secrets.ocids` uma linha `<nome> <OCID>` por segredo e rodar
   `sudo systemctl start koovela-secrets.service`. Conferir os três arquivos em `/etc/koovela/secrets`.
4. **Integrar o PR** que declara os três segredos no `infra/compose/app-host.yml` e esperar o deploy.
5. **Em `/etc/koovela/app.env`**, acrescentar `payments` a `CORE_DOMAINS` e `WORKER_DOMAINS`, incluir
   `MYSQL_USER_PAYMENTS=svc_payments` e fazer um novo deploy, que cria o usuário do banco e carrega o domínio.
6. **Conferir**: `/v1/health` verde e um agendamento sintético pago com cartão de teste. Final `0002` é recusado.

O Pix fica pendente até chegar um webhook assinado com `psp_webhook_secret`. Sem esse segredo, todo webhook é recusado.

**Desfazer**: tirar `payments` de `CORE_DOMAINS` e `WORKER_DOMAINS` e fazer um novo deploy.
