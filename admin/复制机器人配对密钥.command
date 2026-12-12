#!/bin/zsh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "${0:A:h}"
umask 077
mkdir -p .local
node - <<'JS'
const fs = require('node:fs'), crypto = require('node:crypto');
const file = '.local/qq-bridge.key';
try { fs.writeFileSync(file,crypto.randomBytes(32).toString('hex'),{mode:0o600,flag:'wx'}); }
catch (e) { if(e.code !== 'EEXIST') throw e; }
if (!/^[a-f0-9]{64}$/.test(fs.readFileSync(file,'utf8'))) throw Error('配对文件需要核对');
JS
pbcopy < .local/qq-bridge.key
echo '配对密钥已复制。请安全转移到 Windows 的模块密码栏。'
