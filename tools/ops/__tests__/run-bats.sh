#!/bin/sh
# Roda os testes bats de tools/ops num contêiner com bats + jq + openssl.
set -eu
DIR=$(cd "$(dirname "$0")/.." && pwd)
docker build -q -t koovela-ops-bats - >/dev/null <<'DOCKER'
FROM bats/bats:1.13.0@sha256:6e4b9369468b7f3fd8f402ac6cc8ea7b2e4903eae28d08785f31a0245eb51a44
RUN apk add --no-cache jq coreutils openssl
DOCKER
docker run --rm -e TOFU_BACKEND_ENDPOINT=https://stub-ns.compat.objectstorage.sa-saopaulo-1.oraclecloud.com -v "$DIR":/code -w /code koovela-ops-bats __tests__/dev-secrets.test.sh
exec docker run --rm -v "$DIR":/code -w /code koovela-ops-bats __tests__/dev-secrets-init-payload.test.sh