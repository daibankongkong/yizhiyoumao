// 示例值供本地测试使用。云函数和后台通过运行时环境配置各自的存储。
const environmentId = process.env.YZYM_CLOUD_ENV || 'example-env';
const storageBucket = process.env.YZYM_STORAGE_BUCKET || 'example-bucket';
const root = 'cloud://' + environmentId + '.' + storageBucket + '/';
module.exports = { environmentId, storageBucket, root };
