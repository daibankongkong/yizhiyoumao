// 只有核验云存储路径规则后才启用。密钥不写入代码或小程序。
const { environmentId, storageBucket } = require('./storage-config');
const enabled = process.env.YZYM_UPLOADS_VERIFIED === 'true';
module.exports = {
  enabled,
  authorityResponseVerified: enabled,
  environmentId,
  storageBucket,
  pendingPrefix: 'yzym/pending/',
  sealedPrefix: 'yzym/sealed/',
  maxSizeBytes: 2 * 1024 * 1024,
  maxPixels: 8 * 1000 * 1000,
  maxDimension: 4096,
  sessionLifetimeMs: 30 * 60 * 1000,
  verificationLeaseMs: 90 * 1000
};
