#!/bin/sh
# Dump diário do MySQL (MySQL Shell util.dumpInstance) cifrado com restic na OCI e no R2 (REQ-FND-050/051).
# Só é `completed` quando a cópia externa (R2) termina (data-model §1.3).
. "${KOOVELA_LIB:-/usr/local/bin/lib.sh}"
DAY=$(date -u +%Y-%m-%d)
DIR=/srv/koovela/backup/dump-$DAY
KIND_TAGS="--tag kind=daily"
[ "$(date -u +%d)" = 01 ] && KIND_TAGS="$KIND_TAGS --tag kind=monthly"
trap 'write_metrics daily 0 0; log_event platform.backup.failed.v1 "{\"kind\":\"daily\",\"date\":\"$DAY\"}"; rm -rf "$DIR"' EXIT INT TERM
rm -rf "$DIR"; mkdir -p "$(dirname "$DIR")"
log_event platform.backup.started.v1 "{\"kind\":\"daily\",\"date\":\"$DAY\"}"
if command -v resolve_mysql_host >/dev/null 2>&1; then
  DB_HOST=$(resolve_mysql_host)
else
  DB_HOST=${MYSQL_HOST:-${PRIVATE_IP:-127.0.0.1}}
fi
MYSQL="mysql -h $DB_HOST -uroot -p$(cat $S/mysql_root_password) -N"

# Versão por domínio de cada tenant no instante do dump (spec 002, T088): lida antes e depois. Se uma
# migração mudou alguma no meio, o snapshot leva a marca `tenant-versions=migrating` e nenhuma versão
# (a restauração confia só no _migrations copiado). O backup não pega a trava de migração: não a interrompe.
VERSIONS_SQL="SELECT t.schema_name, v.domain, v.version FROM koovela_platform.tenancy_tenant t JOIN koovela_platform.tenancy_tenant_domain_version v ON v.tenant_id = t.tenant_id ORDER BY 1, 2"
versions_before=$($MYSQL -e "$VERSIONS_SQL" 2>/dev/null || echo unavailable)

MYSQLSH_PW=$(cat "$S/mysql_root_password") mysqlsh --no-wizard --js \
  -e "shell.connect('mysql://root@${DB_HOST}:3306', os.getenv('MYSQLSH_PW')); util.dumpInstance('$DIR', {threads: 2, consistent: true, compression: 'zstd', ocimds: false, compatibility: ['strip_invalid_grants']})"

versions_after=$($MYSQL -e "$VERSIONS_SQL" 2>/dev/null || echo unavailable)
if [ "$versions_before" = "$versions_after" ] && [ "$versions_after" != unavailable ]; then
  printf '%s\n' "$versions_after" > "$DIR/tenant-versions.tsv"
  KIND_TAGS="$KIND_TAGS --tag tenant-versions=ok"
else
  KIND_TAGS="$KIND_TAGS --tag tenant-versions=migrating"
fi

# Manifesto exato por tabela no instante do dump (contagem + CHECKSUM TABLE), usado pelo teste de restauração.
$MYSQL -e "SELECT CONCAT(table_schema,'.',table_name) FROM information_schema.tables WHERE table_schema LIKE 'koovela\\_%' AND table_type='BASE TABLE'" |
while read -r t; do
  printf '%s\t%s\t%s\n' "$t" "$($MYSQL -e "SELECT COUNT(*) FROM $t")" "$($MYSQL -e "CHECKSUM TABLE $t" | cut -f2)"
done > "$DIR/koovela-manifest.tsv"

SIZE=$(du -sb "$DIR" | cut -f1)
with_oci restic backup --quiet --host "$KOOVELA_ENV-db" $KIND_TAGS --tag "date=$DAY" "$DIR"
with_r2 restic backup --quiet --host "$KOOVELA_ENV-db" $KIND_TAGS --tag "date=$DAY" "$DIR"

trap - EXIT INT TERM
rm -rf "$DIR"
write_metrics daily 1 "$SIZE"
log_event platform.backup.completed.v1 "{\"kind\":\"daily\",\"date\":\"$DAY\",\"size_bytes\":$SIZE,\"destinations\":[\"oci-object-storage\",\"cloudflare-r2\"]}"
