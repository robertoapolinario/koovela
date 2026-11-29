#!/bin/sh
# Teste do tools/ci/tree-guard.sh num repositório temporário: remoção pequena passa; árvore vazia e
# remoção acima do limite falham. Uso: sh tools/ci/tree-guard.test.sh
set -eu
GUARD="$(cd "$(dirname "$0")" && pwd)/tree-guard.sh"
T=$(mktemp -d "${TMPDIR:-/tmp}/tree-guard.XXXXXX"); trap 'rm -rf "$T"' EXIT
cd "$T"; git init -q; git config user.email t@t; git config user.name t; git config commit.gpgsign false
for i in 1 2 3 4 5 6 7 8 9 10; do echo "$i" > "f$i"; done
git add . && git commit -qm base --no-verify; base=$(git rev-parse HEAD)
git rm -q f1 && git commit -qm pequena --no-verify
sh "$GUARD" "$base" HEAD >/dev/null || { echo "✖ remoção de 10% deveria passar"; exit 1; }
git rm -q f2 f3 f4 f5 f6 f7 && git commit -qm grande --no-verify
if sh "$GUARD" "$base" HEAD >/dev/null 2>&1; then echo "✖ remoção de 66% deveria falhar"; exit 1; fi
git reset -q --hard "$base"; git rm -q -r . && git commit -qm vazia --allow-empty --no-verify
if sh "$GUARD" "$base" HEAD >/dev/null 2>&1; then echo "✖ árvore vazia deveria falhar"; exit 1; fi
echo "✔ tree-guard: 3 casos"
