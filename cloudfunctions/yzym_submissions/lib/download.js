const https = require('https');
function fault(code, message) { return Object.assign(new Error(message), { businessCode: code }); }
function fetchBounded(url, maximum, request = https.get) {
  let parsed;
  try { parsed = new URL(url); } catch (_) { throw fault('UPLOAD_NOT_READY', '照片暂时无法读取，请稍后重试'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw fault('UPLOAD_NOT_READY', '照片暂时无法读取，请稍后重试');
  return new Promise((resolve, reject) => {
    let settled = false, requestHandle;
    const finish = (error, bytes) => { if (settled) return; settled = true; error ? reject(error) : resolve(bytes); };
    try {
      requestHandle = request(parsed, { timeout: 15000, headers: { 'Accept-Encoding': 'identity' } }, response => {
        const abort = error => { finish(error); response.destroy(); if (requestHandle) requestHandle.destroy(); };
        if (response.statusCode !== 200 || (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
          abort(fault('UPLOAD_NOT_READY', '照片暂时无法读取，请确认上传完成')); return;
        }
        const lengthHeader = response.headers['content-length'];
        if (lengthHeader !== undefined && (!/^[0-9]+$/.test(String(lengthHeader)) || Number(lengthHeader) > maximum)) {
          abort(fault('INVALID_IMAGE', '照片超过大小限制，请压缩后重试')); return;
        }
        const chunks = []; let length = 0;
        response.on('data', chunk => {
          if (settled) return;
          length += chunk.length;
          if (length > maximum) { abort(fault('INVALID_IMAGE', '照片超过大小限制，请压缩后重试')); return; }
          chunks.push(Buffer.from(chunk));
        });
        response.on('end', () => finish(null, Buffer.concat(chunks, length)));
        response.on('aborted', () => finish(fault('UPLOAD_NOT_READY', '照片读取中断，请重试')));
        response.on('error', () => finish(fault('UPLOAD_NOT_READY', '照片读取失败，请重试')));
      });
      requestHandle.on('error', () => finish(fault('UPLOAD_NOT_READY', '照片读取失败，请重试')));
      requestHandle.on('timeout', () => { finish(fault('UPLOAD_NOT_READY', '照片读取超时，请重试')); requestHandle.destroy(); });
    } catch (_) { finish(fault('UPLOAD_NOT_READY', '照片暂时无法读取，请稍后重试')); }
  });
}
async function downloadBounded(cloud, fileId, maximum, fetcher = fetchBounded) {
  // URL 只由 CloudBase 对已经核验的精确 fileID 签发，客户端不能提供 URL。
  const response = await cloud.getTempFileURL({ fileList: [{ fileID: fileId, maxAge: 60 }] });
  const result = response.fileList && response.fileList.find(item => item.fileID === fileId);
  if (!result || result.status !== 0 || typeof result.tempFileURL !== 'string') throw fault('UPLOAD_NOT_READY', '照片暂时无法读取，请确认上传完成');
  // 不跟随重定向；有无 Content-Length 都最多读取 maximum 字节。
  return fetcher(result.tempFileURL, maximum);
}
module.exports = { fetchBounded, downloadBounded };
