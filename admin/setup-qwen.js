const readline = require('node:readline/promises');
const { save, MODELS, PROFILES, profile, validateKey } = require('./lib/qwen-config');
const { embed, compare } = require('./lib/qwen-images');
const { thumbnail } = require('../cloudfunctions/yzym_aiRecognize/lib/thumbnail');
const { PNG } = require('../cloudfunctions/yzym_aiRecognize/node_modules/pngjs');
async function secret(provider) {
  if (!process.stdin.isTTY) throw Error('请在本机终端输入密钥，不要发到聊天或作为命令参数');
  process.stdout.write('粘贴“' + profile(provider).name + '”API Key，然后回车（输入不显示）：');
  return new Promise(resolve => {
    let value = '';
    process.stdin.setRawMode(true); process.stdin.resume();
    const listener = bytes => {
      for (const c of bytes.toString('utf8')) {
        if (c === '\r' || c === '\n') { process.stdin.off('data', listener); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n'); resolve(value.trim()); return; }
        if (c === '\u0003') { process.stdin.setRawMode(false); process.exit(1); }
        if (c === '\u007f') value = value.slice(0, -1); else value += c;
      }
    };
    process.stdin.on('data', listener);
  });
}
async function verifyConfiguration(config, image, deps = {}) {
  validateKey(config.key);
  const vector = deps.embed || embed, vision = deps.compare || compare;
  const log = deps.log || console.log;
  const safeMessage = error => error?.businessCode?.startsWith('AI_') && typeof error.message === 'string' && !error.message.includes(config.key) ? error.message : '验证未完成，请检查接口及网络';
  let vectorError = null, visionError = null;
  log('[1/2] 正在验证图片检索：qwen3-vl-embedding（' + profile(config.provider).host + '）…');
  try { await vector({ key: config.key, provider: config.provider, images: [image] }); log('[1/2] 图片检索验证通过。'); }
  catch (error) {
    vectorError = error; log('[1/2] ' + safeMessage(error));
    if (error.httpStatus === 401) throw Object.assign(Error(safeMessage(error)), { businessCode: 'AI_AUTH_ERROR', httpStatus: 401 });
  }
  log('[2/2] 正在验证视觉对比：' + config.model + '（' + profile(config.provider).host + '）…');
  try { await vision({ key: config.key, provider: config.provider, model: config.model, target: image, images: [image] }); log('[2/2] 视觉对比验证通过。'); }
  catch (error) { visionError = error; log('[2/2] ' + safeMessage(error)); }
  if (vectorError || visionError) {
    const summary = vectorError && !visionError ? '视觉对比已通过，说明该密钥可调用所选视觉模型；图片检索接口仍受限，请根据[1/2]具体错误码处理。'
      : !vectorError ? '图片检索已通过；所选视觉模型未通过，请根据[2/2]具体错误码处理。'
      : '图片检索与视觉对比均未通过，请根据两步的具体错误码核对平台服务状态。';
    throw Object.assign(Error(summary + ' 尚未保存新配置。'), { businessCode: 'AI_CONFIGURATION_INCOMPLETE' });
  }
}
async function main() {
  if (!process.stdin.isTTY) throw Error('请双击“配置千问识图.command”，在本机终端操作');
  console.log('一职有猫 · 配置电脑版千问识图\n先选择密钥所属平台。不同平台的 API Key 不一定通用，不会自动切换接口重试。\n不会提取小程序云函数中的密钥。\n1. 千问AI平台（现有小程序同款接口）：maas.qianwenaiapi.com\n2. 阿里云百炼北京：dashscope.aliyuncs.com');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const selection = (await rl.question('选择密钥所属平台，直接回车选 1（q 取消）：')).trim() || '1';
  if (selection === 'q') { rl.close(); console.log('已取消，未保存密钥。'); return; }
  const provider = ({ '1': 'qwen-platform', '2': 'aliyun-beijing' })[selection];
  if (!provider) { rl.close(); throw Object.assign(Error('平台序号无效，未保存'), { businessCode: 'INVALID_ARGUMENT' }); }
  console.log('已选择：' + PROFILES[provider].name + '\n本次验证只发送至 ' + PROFILES[provider].host + '。\n验证会发送一张合成色块图，可能产生少量 API 费用，不会发送档案或真实猫照。\n验证通过后，密钥保存在本机 admin/.local/qwen.json，仅当前系统用户可读。');
  const confirmation = (await rl.question('同意验证并在本机保存此配置？输入“确认”继续（q 取消）：')).trim();
  if (!['确认', '确定'].includes(confirmation)) { rl.close(); console.log('已取消，未保存密钥。'); return; }
  console.log('1. qwen3.8-max（默认，细节对比）\n2. qwen3.8-flash（速度优先）\n3. qwen3.7-plus');
  const choice = (await rl.question('选择视觉模型序号，直接回车选择 1：')).trim() || '1';
  const model = MODELS[Number(choice) - 1];
  if (!model) { rl.close(); throw Object.assign(Error('模型序号无效，未保存'), { businessCode: 'INVALID_ARGUMENT' }); }
  rl.close();
  const key = await secret(provider);
  validateKey(key);
  const png = new PNG({ width: 16, height: 16 }); png.data.fill(255);
  const image = thumbnail(PNG.sync.write(png));
  await verifyConfiguration({ key, model, provider }, image);
  await save({ key, model, provider });
  console.log('千问配置已验证并保存。刷新后台“以图找猫”即可使用，无需重启。没有发送真实猫照或修改云端档案。');
}
if (require.main === module) main().catch(error => { console.error(error.businessCode ? error.message : '配置未完成，请核对所选平台、密钥格式、模型权限或网络后重试。'); console.error('没有保存新配置；如果原先已有配置，则保持原配置。'); process.exitCode = 1; });
module.exports = { verifyConfiguration };
