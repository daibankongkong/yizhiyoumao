const http = require('node:http');
const { fromEnvironment } = require('../lib/deployment');
try {
  const access = fromEnvironment(), port = Number(process.env.ADMIN_PORT || 4318);
  const host = access.remote ? new URL(access.publicOrigin).host : '127.0.0.1:' + port;
  const request = http.get({ hostname: '127.0.0.1', port, path: '/healthz', headers: { host }, timeout: 3000 }, response => {
    response.resume(); process.exitCode = response.statusCode === 200 ? 0 : 1;
  });
  request.on('timeout', () => request.destroy()); request.on('error', () => { process.exitCode = 1; });
} catch { process.exitCode = 1; }
