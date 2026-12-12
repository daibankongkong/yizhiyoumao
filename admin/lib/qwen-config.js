const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const FILE = path.join(__dirname, '../.local/qwen.json');
const MODELS = ['qwen3.8-max', 'qwen3.8-flash', 'qwen3.7-plus'];
const PROFILES = Object.freeze({
  'qwen-platform': Object.freeze({ name: '千问AI平台（与现有小程序接口相同）', host: 'maas.qianwenaiapi.com', base: 'https://maas.qianwenaiapi.com' }),
  'aliyun-beijing': Object.freeze({ name: '阿里云百炼北京', host: 'dashscope.aliyuncs.com', base: 'https://dashscope.aliyuncs.com' })
});
function profile(provider = 'aliyun-beijing') {
  if (!Object.prototype.hasOwnProperty.call(PROFILES, provider)) throw Error('接口来源无效，请在配置向导中选择密钥所属平台');
  return PROFILES[provider];
}
function validateKey(key) {
  if (typeof key !== 'string' || key.length < 16 || key.length > 1024 || /\s/.test(key)) throw Object.assign(Error('密钥格式无效，请在本机粘贴完整API Key'), { businessCode: 'AI_KEY_INVALID' });
  if (/[*…]/.test(key) || key.includes('...')) throw Object.assign(Error('粘贴的密钥包含遮罩星号或省略号，不能用于调用。请使用创建时保存的完整API Key，不要复制列表中的遮罩值。'), { businessCode: 'AI_KEY_MASKED' });
  return key;
}
function validate(value) {
  if (!value || !MODELS.includes(value.model)) throw Error('千问本机配置无效，请重新运行配置向导');
  validateKey(value.key);
  const provider = value.provider || 'aliyun-beijing'; profile(provider);
  return { key: value.key, model: value.model, provider, embeddingModel: 'qwen3-vl-embedding' };
}
async function load(env = process.env, file = FILE) {
  if (env.ADMIN_QWEN_API_KEY) return validate({ key: env.ADMIN_QWEN_API_KEY, model: env.ADMIN_QWEN_MODEL || 'qwen3.8-max', provider: env.ADMIN_QWEN_PROVIDER || 'aliyun-beijing' });
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || (stat.mode & 0o077)) throw Error('千问配置文件权限需要核对');
    return validate(JSON.parse(await fs.readFile(file, 'utf8')));
  } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function save(config, file = FILE) {
  const value = validate(config), folder = path.dirname(file);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(folder);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('配置目录需要核对');
  await fs.chmod(folder, 0o700);
  const temporary = file + '.' + crypto.randomBytes(8).toString('hex');
  await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
  await fs.rename(temporary, file);
}
module.exports = { load, save, FILE, MODELS, PROFILES, profile, validateKey };
