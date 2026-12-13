#!/bin/sh
# Liga os documentos privados (repositório koovela-specs) ao clone de código por links simbólicos.
# Constituição, specs, Documento Fundamental, bkp/ e arquivos de agente ficam no koovela-specs privado,
# nunca neste repositório público (CONST 4.2). Aqui eles aparecem como links, ignorados pelo git.
#
# Uso:
#   sh tools/dev/link-specs.sh            clona ou atualiza o koovela-specs e cria os links
#   sh tools/dev/link-specs.sh --check    só confere se todos os links existem e resolvem
#   sh tools/dev/link-specs.sh --migrate  como o padrão, mas aceita trocar uma pasta real por link
#                                         quando o conteúdo dela é igual ao do koovela-specs; a pasta
#                                         antiga vai para ~/.koovela/pre-link/<data>/, nunca é apagada
#
# Variáveis: KOOVELA_SPECS_DIR (padrão: pasta koovela-specs ao lado do clone principal de código)
#            KOOVELA_SPECS_REPO (padrão: https://github.com/robertoapolinario/koovela-specs.git)
set -eu

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
# Em worktree, o clone principal é o pai do diretório comum do git; o koovela-specs fica ao lado dele.
COMMON=$(cd "$ROOT" && cd "$(git rev-parse --git-common-dir)" && pwd)
MAIN=$(dirname "$COMMON")
SPECS=${KOOVELA_SPECS_DIR:-$(dirname "$MAIN")/koovela-specs}
REPO=${KOOVELA_SPECS_REPO:-https://github.com/robertoapolinario/koovela-specs.git}
PATHS=".specify specs docs/fundamental bkp .claude/skills .agents"

MODE=link
case "${1:-}" in
  --check) MODE=check ;;
  --migrate) MODE=migrate ;;
  '') ;;
  *) echo "uso: link-specs.sh [--check|--migrate]" >&2; exit 2 ;;
esac

if [ "$MODE" = check ]; then
  fail=0
  for p in $PATHS; do
    if [ -L "$ROOT/$p" ] && [ -e "$ROOT/$p" ]; then
      echo "✔ $p -> $(readlink "$ROOT/$p")"
    else
      echo "✖ $p não é link ou não resolve" >&2
      fail=1
    fi
  done
  exit $fail
fi

if [ -d "$SPECS/.git" ]; then
  if [ -z "$(git -C "$SPECS" status --porcelain)" ]; then
    git -C "$SPECS" pull --ff-only --quiet || echo "⚠ não consegui atualizar $SPECS (pull --ff-only); sigo com o que está lá" >&2
  else
    echo "⚠ $SPECS tem alterações locais; não atualizei" >&2
  fi
elif [ -e "$SPECS" ]; then
  echo "✖ $SPECS existe mas não é um clone git" >&2
  exit 1
else
  git clone --quiet "$REPO" "$SPECS"
fi

STAMP=$(date +%Y%m%d-%H%M%S)
for p in $PATHS; do
  target="$SPECS/$p"
  link="$ROOT/$p"
  if [ ! -e "$target" ]; then
    echo "✖ $target não existe no koovela-specs" >&2
    exit 1
  fi
  if [ -L "$link" ]; then
    [ "$(readlink "$link")" = "$target" ] && { echo "✔ $p"; continue; }
    rm "$link"
  elif [ -e "$link" ]; then
    if [ "$MODE" != migrate ]; then
      echo "✖ $p é uma pasta real; confira e rode com --migrate para trocá-la por link" >&2
      exit 1
    fi
    if ! diff -rq -x .DS_Store "$link" "$target" >/dev/null; then
      echo "✖ $p difere do koovela-specs; leve as diferenças para lá antes de migrar:" >&2
      diff -rq -x .DS_Store "$link" "$target" >&2 || true
      exit 1
    fi
    keep="$HOME/.koovela/pre-link/$STAMP/$p"
    mkdir -p "$(dirname "$keep")"
    mv "$link" "$keep"
    echo "↪ $p antigo guardado em $keep"
  fi
  mkdir -p "$(dirname "$link")"
  ln -s "$target" "$link"
  echo "✔ $p -> $target"
done
