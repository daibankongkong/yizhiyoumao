const os = require('node:os');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { privateIPv4, invalid } = require('./lib/deployment');
function lanOrigin(interfaces = os.networkInterfaces(), env = process.env) {
  const port = env.ADMIN_PORT || '4318';
  if (!/^\d+$/.test(port) || +port < 1 || +port > 65535) throw invalid('后台端口无效');
  const candidates = Object.entries(interfaces).flatMap(([name, rows]) => rows.filter(row => !row.internal && row.family === 'IPv4' && privateIPv4(row.address)).map(row => ({ name, address: row.address })));
  let selected;
  if (env.ADMIN_LAN_IP) selected = candidates.find(row => row.address === env.ADMIN_LAN_IP);
  else selected = candidates.find(row => row.name === 'en0') || (candidates.length === 1 ? candidates[0] : null);
  if (!selected) throw invalid('没有找到明确的局域网地址；请连接路由器，多个网卡时用ADMIN_LAN_IP指定本机内网地址');
  return 'http://' + selected.address + ':' + Number(port);
}
async function main() {
  if (!await require('./lib/accounts').createAccounts().hasActive()) throw invalid('请先双击“设置登录账号.command”，设置自己的账号和密码，再启动局域网后台。');
  const origin = lanOrigin();
  console.log('一职有猫 · 局域网后台\nWindows电脑连接同一路由器后，在浏览器打开：' + origin);
  console.log('仅在可信的家庭或办公网络使用，HTTP连接未加密；Mac需保持开机并保留此窗口。');
  const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], { stdio: 'inherit', env: { ...process.env, ADMIN_ACCESS: 'lan', ADMIN_MODE: 'cloud', ADMIN_PUBLIC_ORIGIN: origin, ADMIN_BIND_HOST: new URL(origin).hostname } });
  child.on('error', () => { console.error('局域网后台未能启动'); process.exitCode = 1; });
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal ? 1 : 0); });
}
if (require.main === module) main().catch(error => { console.error(error.code === 'ADMIN_DEPLOYMENT_INVALID' ? error.message : '账号配置暂不可用，请先核对登录账号。'); process.exitCode = 1; });
module.exports = { lanOrigin };
