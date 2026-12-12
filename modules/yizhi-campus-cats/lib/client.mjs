import { createHmac, randomBytes } from 'node:crypto';
import { isIPv4 } from 'node:net';

export async function callMac(settings, action, input, signal) {
  let origin;
  try { origin = new URL(settings.origin); } catch { throw Error('请在模块设置里填写 Mac 局域网后台地址'); }
  const [a, b] = origin.hostname.split('.').map(Number);
  if (origin.protocol !== 'http:' || !isIPv4(origin.hostname) || !(a === 10 || a === 192 && b === 168 || a === 172 && b >= 16 && b <= 31)
      || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)
    throw Error('Mac 地址应为可信局域网的 HTTP 地址，如 http://192.168.50.184:4318');
  if (!/^[a-f0-9]{64}$/.test(settings.key)) throw Error('请在模块设置里填写 Mac 配对密钥');
  const body = JSON.stringify(input), stamp = String(Date.now()), nonce = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', settings.key).update([action, stamp, nonce, body].join('\n')).digest('hex');
  let response;
  try {
    response = await fetch(new URL('/api/qq/' + action, origin), { method: 'POST', redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(90000)]), body, headers: {
        'content-type': 'application/json', 'x-qq-time': stamp, 'x-qq-nonce': nonce, 'x-qq-signature': signature
      } });
  } catch { throw Error('Mac 后台连接中断，请确认局域网连接和后台运行状态'); }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Error(result.message || 'Mac 后台暂时无法处理请求');
  return result;
}
