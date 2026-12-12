const fs = require('node:fs/promises');
const path = require('node:path');
const CONFIG_FILE = path.join(__dirname, '..', '.local', 'cloud.json');
const KEYS = ['ADMIN_MODE', 'ADMIN_CLOUD_ENV', 'ADMIN_OPERATOR_ID', 'CLOUDBASE_APIKEY'];

async function loadCloudConfig(env = process.env, filename = CONFIG_FILE) {
  // 显式演示启动不会读取正式密钥。
  if (env.ADMIN_MODE === 'demo') return { ...env };
  let config;
  try {
    const stat = await fs.lstat(filename);
    if (!stat.isFile() || (stat.mode & 0o077)) throw new Error('本机正式配置文件权限需要核对');
    config = JSON.parse(await fs.readFile(filename, 'utf8'));
  } catch (error) { if (error.code === 'ENOENT') return { ...env }; throw error; }
  if (!config || Array.isArray(config) || typeof config !== 'object') throw new Error('本机正式配置格式无效');
  const selected = Object.fromEntries(KEYS.filter(key => config[key] !== undefined).map(key => [key, config[key]]));
  return { ...selected, ...env };
}

async function saveCloudConfig(config, filename = CONFIG_FILE) {
  const directory = path.dirname(filename);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700);
  const temporary = filename + '.tmp';
  const selected = Object.fromEntries(KEYS.filter(key => config[key] !== undefined).map(key => [key, config[key]]));
  await fs.writeFile(temporary, JSON.stringify(selected, null, 2), { mode: 0o600, flag: 'wx' });
  await fs.rename(temporary, filename);
}
module.exports = { CONFIG_FILE, loadCloudConfig, saveCloudConfig };
