#!/bin/sh
# koovela-partitions-monthly — manutenção mensal de partições da agenda (spec 008, T055).
#
# Roda `infra/migrations/src/partitions-cli.ts` pela imagem `migrate` da versão atual, com a
# credencial do migrador (já montada no serviço `migrate` do Compose). Respeita `deploy.lock` para
# não coincidir com um deploy em andamento e alerta no ntfy em caso de falha.
set -eu

STATE_DIR=${STATE_DIR:-/var/lib/koovela}
COMPOSE_DIR=${COMPOSE_DIR:-/opt/koovela/infra/compose}
COMPOSE_ENV=${COMPOSE_ENV:-/etc/koovela/compose.env}
HOST_ENV=${HOST_ENV:-/etc/koovela/app.env}
DATA_ENV=${DATA_ENV:-/etc/koovela/data.env}
SECRETS_DIR=${SECRETS_DIR:-/etc/koovela/secrets}
DOCKER=${DOCKER:-docker}
ENVIRONMENT=${KOOVELA_ENV:-dev}

if [ -z "${COMPOSE_FILE:-}" ] && [ -f "$COMPOSE_ENV" ]; then
  COMPOSE_FILE=$(grep -E '^COMPOSE_FILE=' "$COMPOSE_ENV" | head -1 | cut -d= -f2- | tr -d '\r')
fi
COMPOSE_FILE=${COMPOSE_FILE:-$COMPOSE_DIR/app-host.yml}
COMPOSE_ARGS=""
for f in $(echo "$COMPOSE_FILE" | tr ':' ' '); do
  case "$f" in /*) ;; *) f="$COMPOSE_DIR/$f" ;; esac
  COMPOSE_ARGS="$COMPOSE_ARGS -f $f"
done

import_env() {
  file=$1; shift
  [ -f "$file" ] || return 0
  for k in "$@"; do
    eval "cur=\${$k:-}"
    if [ -z "$cur" ]; then
      val=$(grep -E "^${k}=" "$file" | head -1 | cut -d= -f2- | tr -d '\r')
      [ -n "$val" ] && export "$k=$val"
    fi
  done
  return 0
}
import_env "$HOST_ENV" PRIVATE_IP CORE_DOMAINS WORKER_DOMAINS
import_env "$DATA_ENV" PRIVATE_IP KOOVELA_ENV GRAFANA_CLOUD_OTLP_ENDPOINT

read_secret() { [ -r "$SECRETS_DIR/$1" ] && tr -d '\r\n' < "$SECRETS_DIR/$1" || true; }
NTFY_URL=${NTFY_URL:-$(read_secret ntfy_url)}
NTFY_TOKEN=${NTFY_TOKEN:-$(read_secret ntfy_token)}

alert() {
  echo "ALERTA: $*" >&2
  [ -n "$NTFY_URL" ] || return 0
  if [ -n "$NTFY_TOKEN" ]; then
    curl -fsS -m 10 -H "Authorization: Bearer $NTFY_TOKEN" -H "Priority: urgent" -H "Tags: rotating_light" \
      -d "[$ENVIRONMENT] $*" "$NTFY_URL" >/dev/null 2>&1 || true
  else
    curl -fsS -m 10 -H "Priority: urgent" -H "Tags: rotating_light" -d "[$ENVIRONMENT] $*" "$NTFY_URL" >/dev/null 2>&1 || true
  fi
}

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

LOCK="$STATE_DIR/deploy.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  echo "koovela-partitions-monthly: deploy em andamento ($(cat "$LOCK/owner" 2>/dev/null || echo '?')); pulando execução"
  exit 0
fi
trap 'rm -rf "$LOCK"' EXIT INT TERM
echo "$$ $(now) partitions-monthly" > "$LOCK/owner"

CURRENT=$(cat "$STATE_DIR/current" 2>/dev/null || echo "")
IMAGES_ENV="$STATE_DIR/images.$CURRENT.env"
if [ -z "$CURRENT" ] || [ ! -f "$IMAGES_ENV" ]; then
  alert "manutenção mensal de partições falhou: versão atual ou $IMAGES_ENV ausente"
  exit 1
fi

echo "• manutenção mensal de partições (versão $CURRENT)"
if ! $DOCKER compose $COMPOSE_ARGS --env-file "$IMAGES_ENV" --profile tasks run --rm --no-deps \
  --entrypoint node migrate infra/migrations/src/partitions-cli.ts; then
  alert "manutenção mensal de partições falhou em $CURRENT"
  exit 1
fi

echo "✔ partições da agenda verificadas ($CURRENT)"
