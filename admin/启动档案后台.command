#!/bin/zsh
cd "${0:A:h}/.." || exit 1
if ! command -v node >/dev/null 2>&1; then
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi
open http://127.0.0.1:4318
npm run admin
