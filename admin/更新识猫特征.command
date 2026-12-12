#!/bin/zsh
cd "$(dirname "$0")/.." || exit 1
node admin/update-identities.js
read -r '?按回车关闭窗口…'
