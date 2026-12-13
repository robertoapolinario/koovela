#!/bin/sh
# Registra o runner self-hosted oficial do GitHub na dev-hml-01 e o instala como serviço (REQ-FND-096).
# - roda como o usuário `runner`: sem sudo geral, fora do grupo docker, só com `sudo koovela-deploy`;
# - nunca na dev-ws-01 e nunca com segredo de produção (este host só lê o Vault do dev);
# - quais jobs podem usá-lo é regra dos workflows (só push na main e workflow_dispatch), conferida por
#   tools/dev/check-runner-workflows.sh no CI.
# O token de registro vale 1 h: gere com
#   gh api -X POST repos/robertoapolinario/koovela/actions/runners/registration-token --jq .token
# e grave no segredo github_runner_token do Vault do dev antes de rodar este script (ou do primeiro boot).
set -eu
DIR=/opt/actions-runner
TOKEN_FILE=/etc/koovela/secrets/github_runner_token
REPO_URL=${RUNNER_REPO_URL:-https://github.com/robertoapolinario/koovela}
[ "$(hostname)" != dev-ws-01 ] || { echo "✖ o runner nunca roda na dev-ws-01" >&2; exit 1; }
if [ -f "$DIR/.runner" ]; then echo "runner já registrado"; exit 0; fi
if [ ! -s "$TOKEN_FILE" ]; then
  echo "sem $TOKEN_FILE: registre depois com 'sh /opt/koovela/infra/host/runner/register.sh'" >&2
  exit 0
fi
TOKEN=$(cat "$TOKEN_FILE")
cd "$DIR"
su runner -s /bin/sh -c "./config.sh --unattended --replace --url '$REPO_URL' --token '$TOKEN' \
  --name dev-hml-01 --labels dev-hml-01 --work _work"
./svc.sh install runner
./svc.sh start
