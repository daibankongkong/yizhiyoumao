const { Writable } = require('node:stream');
const readline = require('node:readline/promises');
const { apiKeyDatabase } = require('./lib/node-database');
const { EXPECTED_APP_ID } = require('../cloud-shared/collections');
const policy = require('../cloud-shared/policy');
const { saveCloudConfig } = require('./lib/cloud-config');

async function confirmStep(terminal, prompt, print = console.log) {
  while (true) {
    const answer = (await terminal.question(prompt)).trim().toLowerCase();
    if (['确认', '确定', 'y', 'yes'].includes(answer)) return true;
    if (['取消', '退出', 'q', 'n', 'no'].includes(answer)) return false;
    print('请只输入“确认”或“确定”，然后按回车。此处不用填写环境编号或密钥；输入 q 可取消。');
  }
}

async function main() {
  if (!process.stdin.isTTY) throw new Error('请在本机终端中运行配置器');
  let muted = false;
  const output = new Writable({ write(chunk, encoding, next) { if (!muted) process.stdout.write(chunk); next(); } });
  const terminal = readline.createInterface({ input: process.stdin, output, terminal: true });
  try {
    console.log('一职有猫 · 连接正式档案');
    console.log('密钥只在本机输入，输入时不显示。验证通过后，将保存到 admin/.local/cloud.json（仅当前电脑用户可读），用于下次启动。');
    const environment = process.env.ADMIN_CLOUD_ENV || (await terminal.question('输入自己的 CloudBase 环境 ID：')).trim();
    if (!environment) throw new Error('需要 CloudBase 环境 ID');
    console.log('云环境：' + environment);
    const accepted = await confirmStep(terminal, '[1/3] 是否在本机保存连接配置？只输入“确认”后按回车（q 取消）：');
    if (!accepted) { console.log('已取消，未保存任何密钥。'); return; }
    process.stdout.write('[2/3] 粘贴 CloudBase“服务端 API Key”，然后按回车（输入不显示）：');
    muted = true;
    const key = (await terminal.question('')).trim();
    muted = false; process.stdout.write('\n正在只读验证连接和管理员…\n');
    const db = apiKeyDatabase({ ADMIN_CLOUD_ENV: environment, CLOUDBASE_APIKEY: key });
    const result = await db.collection('yzym_users').where({ appId: EXPECTED_APP_ID, status: 'active', role: 'super_volunteer', deletedAt: null }).limit(21).get();
    const candidates = result.data.filter(user => policy.can(user, 'cat.edit') && /^u_[a-f0-9]{64}$/.test(user._id) && user._openid);
    if (!candidates.length || candidates.length > 20) throw new Error('现有超级志愿者账号需要核对');
    let actor;
    if (candidates.length === 1) {
      console.log('找到已有超级志愿者：' + (candidates[0].nickname || '未设置昵称'));
      if (!await confirmStep(terminal, '[3/3] 将该账号设为本机后台操作人？只输入“确认”后按回车（q 取消）：')) { console.log('已取消，未保存任何密钥。'); return; }
      actor = candidates[0];
    } else {
      candidates.forEach((user, index) => console.log((index + 1) + '. ' + (user.nickname || '未设置昵称') + ' · ' + user._id.slice(-8)));
      const selected = Number(await terminal.question('[3/3] 输入本机后台操作人的序号，然后按回车：'));
      if (!Number.isInteger(selected) || selected < 1 || selected > candidates.length) throw new Error('需要明确选择操作人');
      actor = candidates[selected - 1];
    }
    const list = await db.collection('yzym_cats').where({ visibility: 'published', deletedAt: null }).limit(1).get();
    await saveCloudConfig({ ADMIN_MODE: 'cloud', ADMIN_CLOUD_ENV: environment, ADMIN_OPERATOR_ID: actor._id, CLOUDBASE_APIKEY: key });
    console.log('正式连接已只读验证并保存。' + (list.data.length ? '已确认可读取现有公开档案。' : '当前没有公开档案。'));
    console.log('本次没有改动云端档案。请关闭正在运行的演示后台，再双击“启动档案后台.command”。页面顶部应显示“正式数据”。');
  } finally { muted = false; terminal.close(); }
}
if (require.main === module) main().catch(() => { console.error('正式连接未完成，未保存新的配置。请核对服务端 API Key、环境编号、权限或网络后重试。'); process.exitCode = 1; });
module.exports = { main, confirmStep };
