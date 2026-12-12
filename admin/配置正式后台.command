#!/bin/zsh
cd "${0:A:h}/.." || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
node admin/setup-cloud.js
printf '\n按回车关闭此窗口。'
read -r
