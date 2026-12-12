const net = require('node:net');
function invalid(message) { return Object.assign(new Error(message), { code: 'ADMIN_DEPLOYMENT_INVALID' }); }
function privateIPv4(address) {
  if (typeof address !== 'string') return false;
  if (address.startsWith('::ffff:')) address = address.slice(7);
  if (net.isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}
function deployment({ mode = 'local', publicOrigin, bindHost } = {}) {
  if (!['local', 'lan', 'remote'].includes(mode)) throw invalid('ADMIN_ACCESS只能为local、lan或remote');
  if (mode === 'local') {
    if (bindHost && bindHost !== '127.0.0.1') throw invalid('本机模式只能监听127.0.0.1；远程访问需明确启用remote模式');
    return { mode, networked: false, remote: false, publicOrigin: null, bindHost: '127.0.0.1' };
  }
  let url;
  try { url = new URL(publicOrigin); } catch { throw invalid('远程模式需要ADMIN_PUBLIC_ORIGIN，格式为https://后台域名'); }
  if (mode === 'lan') {
    if (typeof publicOrigin !== 'string' || publicOrigin.trim() !== publicOrigin || url.protocol !== 'http:' || !privateIPv4(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash || (bindHost && bindHost !== url.hostname)) throw invalid('局域网模式需要http://内网IPv4地址:端口，且只能监听该内网地址');
    return { mode, networked: true, remote: false, publicOrigin: url.origin, bindHost: url.hostname };
  }
  if (typeof publicOrigin !== 'string' || publicOrigin.trim() !== publicOrigin || url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash || net.isIP(url.hostname) || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(url.hostname) || url.hostname.endsWith('.localhost')) throw invalid('远程入口必须是独立的HTTPS域名，不可包含账号、路径、参数或本机地址');
  const host = bindHost || '127.0.0.1';
  if (!['127.0.0.1', '0.0.0.0'].includes(host)) throw invalid('远程监听地址只能为127.0.0.1或容器内部0.0.0.0');
  return { mode, networked: true, remote: true, publicOrigin: url.origin, bindHost: host };
}
function fromEnvironment(env = process.env) {
  return deployment({ mode: env.ADMIN_ACCESS || 'local', publicOrigin: env.ADMIN_PUBLIC_ORIGIN, bindHost: env.ADMIN_BIND_HOST });
}
module.exports = { deployment, fromEnvironment, invalid, privateIPv4 };
