#!/bin/sh
# Guarda da árvore (proteção contra commit de árvore vazia): falha se algum commit do intervalo BASE..HEAD
# remover mais de LIMITE% dos arquivos rastreados do commit anterior (primeiro pai; merges inclusive).
# Uso: sh tools/ci/tree-guard.sh <base> <head> [limite=50]
# Motivação: o commit a81cd0c (PR #2) saiu com a árvore vazia e apagou os 1.591 arquivos da branch.
set -eu
BASE=$1; HEAD=$2; LIMIT=${3:-50}
# Exceções revisadas, uma por linha: <sha completo> <motivo>. Só para commit já revertido no mesmo PR.
ALLOW="$(cd "$(dirname "$0")" && pwd)/tree-guard.allow"
allowed() { [ -f "$ALLOW" ] && grep -q "^$1 " "$ALLOW"; }
count() { git ls-tree -r --name-only "$1" | wc -l | tr -d ' '; }
fail=0; n=0
for c in $(git rev-list --reverse "$BASE..$HEAD"); do
  n=$((n + 1))
  parent=$(git rev-parse -q --verify "$c^1" || true)
  [ -n "$parent" ] || continue
  before=$(count "$parent")
  [ "$before" -gt 0 ] || continue
  removed=$(git diff --diff-filter=D --name-only "$parent" "$c" | wc -l | tr -d ' ')
  pct=$((removed * 100 / before))
  if [ "$pct" -gt "$LIMIT" ] && allowed "$c"; then
    echo "• $(git log -1 --format='%h' "$c"): remove $pct%, exceção revisada em tools/ci/tree-guard.allow"
  elif [ "$pct" -gt "$LIMIT" ]; then
    echo "✖ $(git log -1 --format='%h %s' "$c"): remove $removed de $before arquivos ($pct% > $LIMIT%)"
    fail=1
  fi
done
if [ "$fail" -ne 0 ]; then
  echo "Commit com remoção em massa. Se for intencional, quebre em commits menores ou ajuste o limite com revisão." >&2
  exit 1
fi
echo "✔ árvore: $n commit(s) sem remover mais de $LIMIT% dos arquivos"
