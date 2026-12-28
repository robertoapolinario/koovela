#!/usr/bin/env bats
# Testes de resolve_mysql_host (infra/host/backup/lib.sh).

setup() {
  export TEST_TMP="$BATS_TEST_TMPDIR"
  mkdir -p "$TEST_TMP/bin"
  export DOCKER="$TEST_TMP/bin/docker"

  cat > "$DOCKER" <<'STUB'
#!/bin/sh
if [ "$1" = "inspect" ]; then
  if [ "${MOCK_DOCKER_FAIL:-0}" = "1" ]; then
    exit 1
  fi
  printf '%s\n' "${MOCK_CONTAINER_IPS:-}"
  exit 0
fi
exit 1
STUB
  chmod +x "$DOCKER"

  # Extrai apenas a função resolve_mysql_host de lib.sh para testar sem depender de /etc/koovela/data.env.
  LIB_SRC="$BATS_TEST_DIRNAME/../lib.sh"
  sed -n '/^resolve_mysql_host()/,/^}/p' "$LIB_SRC" > "$TEST_TMP/resolve.sh"
}

@test "MYSQL_HOST explícito vence sobre container e PRIVATE_IP" {
  MYSQL_HOST="10.99.0.5" PRIVATE_IP="10.20.2.40" MOCK_CONTAINER_IPS="172.19.0.4 " \
    run sh -c ". '$TEST_TMP/resolve.sh' && resolve_mysql_host"
  [ "$status" -eq 0 ]
  [ "$output" = "10.99.0.5" ]
}

@test "com container koovela-mysql-1 rodando em koovela_data usa o primeiro IP do container" {
  unset MYSQL_HOST
  PRIVATE_IP="10.20.2.40" MOCK_CONTAINER_IPS="172.19.0.4 172.20.0.9 " \
    run sh -c ". '$TEST_TMP/resolve.sh' && resolve_mysql_host"
  [ "$status" -eq 0 ]
  [ "$output" = "172.19.0.4" ]
}

@test "sem container local cai para PRIVATE_IP e depois 127.0.0.1" {
  unset MYSQL_HOST
  MOCK_DOCKER_FAIL=1 PRIVATE_IP="10.20.2.40" \
    run sh -c ". '$TEST_TMP/resolve.sh' && resolve_mysql_host"
  [ "$status" -eq 0 ]
  [ "$output" = "10.20.2.40" ]

  unset MYSQL_HOST PRIVATE_IP
  MOCK_CONTAINER_IPS="" \
    run sh -c ". '$TEST_TMP/resolve.sh' && resolve_mysql_host"
  [ "$status" -eq 0 ]
  [ "$output" = "127.0.0.1" ]
}
