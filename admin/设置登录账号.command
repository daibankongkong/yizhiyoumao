#!/bin/zsh
cd "${0:A:h}/.." || exit 1
node admin/setup-account.js
printf '\n按回车关闭窗口。'
read
