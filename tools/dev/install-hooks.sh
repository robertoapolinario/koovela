#!/bin/sh
# Instala os hooks do Git (lefthook: commitlint, gitleaks, spec-lint e eslint) no host.
# Binários ficam em ~/.koovela/bin, fixados por versão e conferidos por SHA-256.
# Uso: sh tools/dev/install-hooks.sh
set -eu
ROOT=$(cd "$(dirname "$0")/../.." && pwd)
VERSION=2.2.4
if [ "$(uname -s)" = Darwin ]; then
  case "$(uname -m)" in
    arm64) F=lefthook_${VERSION}_MacOS_arm64; SUM=1390fe469ffbe7464cb6febde0def687c1cc1684269431408e5d6be2d25e1e02 ;;
    x86_64) F=lefthook_${VERSION}_MacOS_x86_64; SUM=54a458bc122256479c88e2b2dc59c914e698e11a0abc074ae5e022e155e182fd ;;
    *) echo "✖ arquitetura sem suporte: $(uname -m)" >&2; exit 1 ;;
  esac
  DEST="$HOME/.koovela/bin/lefthook-$VERSION"
  if [ ! -x "$DEST" ]; then
    mkdir -p "$HOME/.koovela/bin"
    TMP=$(mktemp "${TMPDIR:-/tmp}/lefthook.XXXXXX")
    curl -fsSL -o "$TMP" "https://github.com/evilmartians/lefthook/releases/download/v$VERSION/$F"
    echo "$SUM  $TMP" | shasum -a 256 -c - >/dev/null || { rm -f "$TMP"; echo "✖ SHA-256 do lefthook não confere" >&2; exit 1; }
    chmod +x "$TMP" && mv "$TMP" "$DEST"
  fi
  # gitleaks da mesma versão do CI (GITLEAKS_VERSION em .github/workflows/pr.yml), para o hook olhar só o staged.
  GL=8.30.1
  case "$(uname -m)" in
    arm64) G=gitleaks_${GL}_darwin_arm64.tar.gz; GSUM=b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5 ;;
    x86_64) G=gitleaks_${GL}_darwin_x64.tar.gz; GSUM=dfe101a4db2255fc85120ac7f3d25e4342c3c20cf749f2c20a18081af1952709 ;;
  esac
  GDEST="$HOME/.koovela/bin/gitleaks-$GL"
  if [ ! -x "$GDEST" ]; then
    TMPD=$(mktemp -d "${TMPDIR:-/tmp}/gitleaks.XXXXXX")
    curl -fsSL -o "$TMPD/$G" "https://github.com/gitleaks/gitleaks/releases/download/v$GL/$G"
    echo "$GSUM  $TMPD/$G" | shasum -a 256 -c - >/dev/null || { rm -rf "$TMPD"; echo "✖ SHA-256 do gitleaks não confere" >&2; exit 1; }
    tar -xzf "$TMPD/$G" -C "$TMPD" gitleaks && chmod +x "$TMPD/gitleaks" && mv "$TMPD/gitleaks" "$GDEST"
    rm -rf "$TMPD"
  fi
fi
cd "$ROOT"
sh tools/dev/lefthook install --force
echo "✔ hooks instalados: $(ls "$(git rev-parse --git-path hooks)" | grep -v sample | tr '\n' ' ')"
# O spec-lint do pre-commit lê specs/ pelo link para o koovela-specs privado (CONST 4.2).
if ! sh tools/dev/link-specs.sh --check >/dev/null 2>&1; then
  echo "⚠ specs/ e demais documentos não estão ligados ao koovela-specs: rode sh tools/dev/link-specs.sh" >&2
fi
