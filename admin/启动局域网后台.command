#!/bin/zsh
cd "${0:A:h}/.." || exit 1
if ! command -v node >/dev/null 2>&1; then
  export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
fi
node admin/start-lan.js
printf '\n后台已停止。按回车关闭窗口。'
read
