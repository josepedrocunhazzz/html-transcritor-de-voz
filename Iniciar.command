#!/bin/zsh
set -eu

cd -- "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

if ! command -v node > /dev/null 2>&1 || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) < 22)'; then
  printf '%s\n' 'Instala Node.js 22 ou posterior e volta a abrir este ficheiro.'
  read -r '?Carrega em Enter para fechar.'
  exit 1
fi

exec node server.mjs --open
