#!/bin/sh
# koovela-disk-cleanup — limpeza segura de disco no host (REQ-FND-021/022/025/026/081/096).
#
#   koovela-disk-cleanup [--images-only] [--keep-env arquivo]…
#
# - Remove apenas imagens antigas de ghcr.io/robertoapolinario/koovela/* sem contêiner.
# - Mantém as imagens da versão atual e da anterior ($STATE_DIR/images.<versão>.env),
#   incluindo migrate e restore-tools, além de qualquer --keep-env informado.
# - Nunca executa docker system prune --volumes, docker volume prune nem docker compose down -v.
# - No modo diário (sem --images-only), também remove logs Worker_*.log e Runner_*.log com mais de
#   7 dias em /opt/actions-runner/_diag, executa journalctl --vacuum-size=500M e alerta no ntfy
#   quando o uso de disco em / passar de 80%.
set -eu

STATE_DIR=${STATE_DIR:-/var/lib/koovela}
SECRETS_DIR=${SECRETS_DIR:-/etc/koovela/secrets}
DOCKER=${DOCKER:-docker}
JOURNALCTL=${JOURNALCTL:-journalctl}
RUNNER_DIAG_DIR=${RUNNER_DIAG_DIR:-/opt/actions-runner/_diag}
IMAGE_PREFIX=${IMAGE_PREFIX:-ghcr.io/robertoapolinario/koovela/}
DISK_ALERT_PCT=${DISK_ALERT_PCT:-80}
ENVIRONMENT=${KOOVELA_ENV:-dev}

read_secret() { [ -r "$SECRETS_DIR/$1" ] && tr -d '\r\n' < "$SECRETS_DIR/$1" || true; }
NTFY_URL=${NTFY_URL:-$(read_secret ntfy_url)}
NTFY_TOKEN=${NTFY_TOKEN:-$(read_secret ntfy_token)}

IMAGES_ONLY=0
KEEP_ENVS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --images-only) IMAGES_ONLY=1; shift ;;
    --keep-env) KEEP_ENVS="$KEEP_ENVS $2"; shift 2 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "argumento desconhecido: $1" >&2; exit 2 ;;
  esac
done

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

used_pct() {
  if [ -n "${DISK_USED_PCT_CMD:-}" ]; then
    sh -c "$DISK_USED_PCT_CMD"
    return
  fi
  df -Pk / | awk 'NR==2 {sub(/%/,"",$5); print $5}'
}

TMP_DIR=$(mktemp -d)
trap 'rm -rf "$TMP_DIR"' EXIT INT TERM
KEEP_REFS="$TMP_DIR/keep.refs"
USED_REFS="$TMP_DIR/used.refs"
: > "$KEEP_REFS"
: > "$USED_REFS"

add_env_refs() {
  env_file=$1
  [ -f "$env_file" ] || return 0
  grep -E '^IMAGE_[A-Z0-9_]+=' "$env_file" | cut -d= -f2- | tr -d '\r' >> "$KEEP_REFS" || true
}

for state_key in current previous; do
  if [ -f "$STATE_DIR/$state_key" ]; then
    ver=$(tr -d '\r\n' < "$STATE_DIR/$state_key")
    [ -n "$ver" ] && add_env_refs "$STATE_DIR/images.$ver.env"
  fi
done
for env_file in $KEEP_ENVS; do
  add_env_refs "$env_file"
done

RC=0

# Imagens referenciadas por qualquer contêiner (ativo ou parado).
if ! $DOCKER ps -a --format '{{.Image}}' >> "$USED_REFS"; then
  echo "koovela-disk-cleanup: falha ao listar contêineres (docker ps -a)" >&2
  RC=1
fi
CIDS=$($DOCKER ps -aq 2>/dev/null || true)
if [ -n "$CIDS" ]; then
  # shellcheck disable=SC2086
  if ! $DOCKER inspect --format '{{.Image}}' $CIDS >> "$USED_REFS"; then
    echo "koovela-disk-cleanup: falha ao inspecionar imagens dos contêineres" >&2
    RC=1
  fi
fi

# Remove somente imagens antigas do prefixo da Koovela sem uso.
IMG_LIST="$TMP_DIR/images.list"
if $DOCKER images --digests --no-trunc --format '{{.Repository}} {{.Tag}} {{.Digest}} {{.ID}}' > "$IMG_LIST"; then
  while read -r repo tag digest img_id; do
    [ -n "${repo:-}" ] || continue
    case "$repo" in
      "${IMAGE_PREFIX}"*) ;;
      *) continue ;;
    esac

    ref_digest=""
    [ -n "${digest:-}" ] && [ "$digest" != "<none>" ] && ref_digest="${repo}@${digest}"
    ref_tag=""
    [ -n "${tag:-}" ] && [ "$tag" != "<none>" ] && ref_tag="${repo}:${tag}"

    keep=0
    if [ -n "$ref_digest" ] && grep -Fqx "$ref_digest" "$KEEP_REFS"; then keep=1; fi
    if [ -n "$ref_tag" ] && grep -Fqx "$ref_tag" "$KEEP_REFS"; then keep=1; fi
    if [ -n "$ref_digest" ] && grep -Fqx "$ref_digest" "$USED_REFS"; then keep=1; fi
    if [ -n "$ref_tag" ] && grep -Fqx "$ref_tag" "$USED_REFS"; then keep=1; fi
    if [ -n "${img_id:-}" ] && grep -Fqx "$img_id" "$USED_REFS"; then keep=1; fi
    [ "$keep" -eq 0 ] || continue

    target="${ref_digest:-${ref_tag:-$img_id}}"
    if ! $DOCKER image rm "$target" >/dev/null 2>&1; then
      echo "koovela-disk-cleanup: falha ao remover imagem $target" >&2
      RC=1
    fi
  done < "$IMG_LIST"
else
  echo "koovela-disk-cleanup: falha ao listar imagens (docker images)" >&2
  RC=1
fi

if [ "$IMAGES_ONLY" -eq 1 ]; then
  exit "$RC"
fi

# Modo diário: logs do runner com mais de 7 dias.
if [ -d "$RUNNER_DIAG_DIR" ]; then
  if ! find "$RUNNER_DIAG_DIR" -maxdepth 1 -type f \( -name 'Worker_*.log' -o -name 'Runner_*.log' \) -mtime +7 -delete; then
    echo "koovela-disk-cleanup: falha ao limpar logs antigos do runner em $RUNNER_DIAG_DIR" >&2
    RC=1
  fi
fi

# Modo diário: journal do systemd limitado a 500M.
if ! $JOURNALCTL --vacuum-size=500M >/dev/null 2>&1; then
  echo "koovela-disk-cleanup: falha ao executar journalctl --vacuum-size=500M" >&2
  RC=1
fi

# Alerta se o uso de disco em / ultrapassar o limite (padrão 80%).
pct=$(used_pct 2>/dev/null || echo "")
if [ -n "$pct" ] && [ "$pct" -gt "$DISK_ALERT_PCT" ]; then
  alert "uso de disco em / atingiu ${pct}% (limite: ${DISK_ALERT_PCT}%)"
fi

exit "$RC"
