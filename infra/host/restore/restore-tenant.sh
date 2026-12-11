#!/bin/sh
# Restauração de um tenant no host de dados (spec 002, T079/T080; research R10; REQ-TEN-055).
#
#   restore-tenant.sh restore <tenant_id> <instante ISO 8601>   → espaço r_<hex32>_<ts> para revisão
#   restore-tenant.sh approve <restore_id> "<justificativa>"     → troca pelo espaço restaurado
#   restore-tenant.sh discard <restore_id>                       → descarta (limpo em 7 dias)
#
# Requer MIGRATE_IMAGE e RESTORE_TOOLS_IMAGE (do release.json, por digest) e KOOVELA_OPERATOR (id
# técnico de quem executa, nunca e-mail). O snapshot vem do restic (OCI; R2 se a OCI falhar): o mais
# recente anterior ao instante. Nada aqui apaga schema: a limpeza é do job diário do workers.
. /usr/local/bin/lib.sh
export KOOVELA_ENV
: "${MIGRATE_IMAGE:?imagem migrate por digest}" "${RESTORE_TOOLS_IMAGE:?imagem restore-tools por digest}" "${KOOVELA_OPERATOR:?id técnico do operador}"
ROOT=/srv/koovela/restore
NETWORK=${RESTORE_NETWORK:-koovela-data_data}

cli() { # args… — o CLI do Koovela na imagem migrate, com o socket do Docker e os segredos do host
  docker run --rm -i \
    --group-add "$(stat -c %g /var/run/docker.sock)" \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -v "$ROOT:$ROOT" \
    -v /etc/koovela/secrets:/run/secrets:ro \
    --network "$NETWORK" \
    -e KOOVELA_ENV -e KOOVELA_OPERATOR -e RESTORE_TOOLS_IMAGE \
    -e MYSQL_HOST=mysql -e MYSQL_MIGRATOR_USER=koovela_migrator -e MYSQL_USER_TENANCY=svc_tenancy \
    -e RESTORE_MYSQL_CONTAINER="${RESTORE_MYSQL_CONTAINER:-koovela-data-mysql-1}" \
    "$MIGRATE_IMAGE" "$@"
}

snapshot_before() { # instante → id do snapshot diário mais recente anterior a ele
  with_oci restic snapshots --tag kind=daily --json |
    jq -r --arg t "$(date -u -d "$1" +%Y-%m-%dT%H:%M:%SZ)" '[.[] | select(.time[0:19] + "Z" <= $t)] | sort_by(.time) | last | .short_id // empty'
}

case "${1:-}" in
  restore)
    TENANT=${2:?tenant_id} POINT=${3:?instante}
    SNAP=$(snapshot_before "$POINT")
    [ -n "$SNAP" ] || { echo "sem snapshot diário anterior a $POINT" >&2; exit 1; }
    WORK="$ROOT/$TENANT-$(date -u +%s)"
    mkdir -p "$WORK"
    started=$(date +%s)
    with_oci restic restore "$SNAP" --target "$WORK" || with_r2 restic restore "$SNAP" --target "$WORK"
    chgrp -R "$(stat -c %g /var/run/docker.sock)" "$WORK" && chmod -R g+rX "$WORK"
    DUMP=$(ls -d "$WORK"/srv/koovela/backup/dump-* | head -1)
    cli tenant restore "$TENANT" --point "$POINT" --dump-dir "$DUMP"
    rm -rf "$WORK"
    echo "tempo da restauração: $(( $(date +%s) - started )) s (meta: 4 h até a troca, SC-006)"
    ;;
  approve) cli tenant restore approve "${2:?restore_id}" --justification "${3:?justificativa}" --operator "$KOOVELA_OPERATOR" ;;
  discard) cli tenant restore discard "${2:?restore_id}" ;;
  *) sed -n '2,11p' "$0"; exit 2 ;;
esac
