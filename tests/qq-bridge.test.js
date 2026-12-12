const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { PNG } = require('../cloudfunctions/yzym_submissions/node_modules/pngjs');
const { demoRuntime } = require('../admin/lib/runtime');
const { createBridge } = require('../admin/lib/qq-bridge');
const { ROOT } = require('../cloud-shared/storage-ledger');

const uploadConfig = { enabled: true, authorityResponseVerified: true };
const notificationConfig = {
  enabled: true,
  miniprogramState: 'developer',
  reviewQueue: { templateId: 'test_queue_template_abcdefghijk', fields: { thing1: 'taskSummary', time2: 'eventTime' } }
};

async function fixture(t) {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-cats-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const cfg = await demoRuntime(path.join(folder, 'db.json'));
  const bytes = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16, 255) });
  const p = { group: '101', sender: '202', author: '303', command: '-404', quote: '505', index: 1,
    admins: ['202'], name: '示例·橘子', image: bytes.toString('base64'), consent: true };
  return { cfg, p, bytes };
}

test('管理员代投生成原生待审核记录、保存两种身份、重试幂等、来源群免重复通知', async t => {
  const { cfg, p } = await fixture(t), bridge = createBridge(cfg, { uploadConfig, notificationConfig });
  await assert.rejects(bridge.handle('submit', { ...p, sender: p.author }), { businessCode: 'FORBIDDEN' });
  assert.match((await bridge.handle('submit', p)).text, /待审核/);
  assert.match((await bridge.handle('submit', p)).text, /已提交过/);
  const [record] = (await cfg.runtime.collection('cat_photos').get()).data;
  assert.equal(record.status, 'pending');
  assert.equal(record.discoveredLocation, '未注明');
  const session = (await cfg.runtime.collection('upload_sessions').doc(record.uploadSessionId).get()).data;
  assert.equal(session.status, 'consumed');
  assert.equal(session.qqSource.sender, p.sender);
  assert.equal(session.qqSource.author, p.author);
  const cursor = { time: 0, id: '' };
  const other = await bridge.handle('events', { group: '999', cursor });
  assert.match(other.items[0].text, /示例·橘子/);
  assert.equal((await bridge.handle('events', { group: '999', cursor: other.items[0].cursor })).items.length, 0);
  assert.equal((await bridge.handle('events', { group: '101', cursor })).items[0].text, '');
});

test('识猫复用原有视觉核对与公开档案，只在允许外发后处理；无候选明确回复', async t => {
  const { cfg, p, bytes } = await fixture(t);
  const catId = 'demo_cat_1', photoId = 'ref1', cloudPath = 'yzym/public/cats/' + catId + '/' + photoId + '/' + 'a'.repeat(32) + '.png';
  const file = ROOT + cloudPath;
  await cfg.runtime.cloud.uploadFile({ cloudPath, fileContent: bytes });
  await cfg.runtime.collection('cats').doc(catId).update({ data: { coverFileId: file, coverPhotoId: photoId } });
  await cfg.runtime.collection('cat_photos').add({ data: { _id: photoId, catId, deletedAt: null, status: 'approved', publicFileId: file } });
  cfg.runtime.cloud.getTempFileURL = async () => ({ fileList: [{ fileID: file, status: 0, tempFileURL: 'https://example.invalid/public-cat' }] });
  let matched = true;
  const bridge = createBridge(cfg, { uploadConfig, settings: () => ({ key: 'fixture', provider: 'qwen-platform' }), ai: {
    download: cfg.runtime.imageDeps.download,
    analyze: async () => ({ isCat: true, quality: 'clear', candidates: matched ? [
      { reference: 'R1', score: 0.9, identityEvidence: 'distinctive', conflicts: [], reasons: ['花纹吻合'] }
    ] : [] })
  } });
  await assert.rejects(bridge.handle('recognize', { ...p, consent: false }), /授权/);
  const answer = await bridge.handle('recognize', p);
  assert.match(answer.text, /示例·橘子/);
  assert.equal(answer.photos.length, 1);
  matched = false;
  assert.match((await bridge.handle('recognize', { ...p, command: '606' })).text, /可能还没收录/);
  assert.equal((await cfg.runtime.collection('cat_photos').get()).data.length, 1);
});

test('群内触发、管理员权限、模拟模式、同群原消息和多图序号', async () => {
  const mod = (await import('../modules/yizhi-campus-cats/index.mjs')).default;
  const { quoted, intent } = await import('../modules/yizhi-campus-cats/lib/messages.mjs');
  assert.equal(intent('这是示例橘猫吗？').action, 'recognize');
  assert.deepEqual(intent('第2张，投稿给 示例橘猫 编号 cat_a，地点：食堂'), { action: 'submit', name: '示例橘猫', catId: 'cat_a', location: '食堂', index: 2 });
  const replies = [];
  let handler, native = 0;
  const api = { settings: () => ({ groups: '111', admins: '222', live: false }), onDispose() {}, every() {},
    on(_, fn) { handler = fn; }, reply: (_, text) => replies.push(text), native: async () => { native++; } };
  mod.setup(api);
  const msg = { kind: 'group', platform: 'qq', groupId: '111', chatId: 'group:111', userId: '333', mentioned: true, replyId: '444', text: '投稿给示例橘猫' };
  for (const change of [{ mentioned: false }, { replyId: '' }, { groupId: '112' }, { kind: 'private' }]) await handler({ ...msg, ...change });
  assert.equal(replies.length, 0);
  await handler(msg);
  assert.match(replies.pop(), /管理 QQ/);
  await handler({ ...msg, userId: '222' });
  assert.match(replies.pop(), /模拟/);
  assert.equal(native, 0);
  const raw = { message_type: 'group', message_id: 444, group_id: 111, sender: { user_id: 777 },
    message: ['a','b'].map(file => ({ type: 'image', data: { file } })) };
  api.native = async () => raw;
  api.core = { hub: { mediaBytes: async (_, seg) => Buffer.from(seg.data.file) } };
  await assert.rejects(quoted(api, msg, null), /多张图/);
  assert.equal((await quoted(api, msg, 2)).image, Buffer.from('b').toString('base64'));
  raw.group_id = 112;
  await assert.rejects(quoted(api, msg, 1), /本群/);
});

test('Windows 签名客户端至后台入口，拒绝错误密钥和原样重放', async t => {
  const crypto = require('node:crypto');
  const { Readable } = require('node:stream');
  const { createHttpHandler } = require('../admin/lib/qq-bridge');
  const { callMac } = await import('../modules/yizhi-campus-cats/lib/client.mjs');
  const { cfg } = await fixture(t);
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-key-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const key = crypto.randomBytes(32).toString('hex'), keyFile = path.join(folder, 'key');
  await fs.writeFile(keyFile, key);
  const handle = createHttpHandler(createBridge(cfg), keyFile);
  const receive = async (url, options) => {
    const req = Object.assign(Readable.from([Buffer.from(options.body)]), { method: options.method, headers: options.headers });
    return handle(req, (status, value) => Response.json(value, { status }), url.pathname.split('/').pop());
  };
  let last;
  t.mock.method(global, 'fetch', async (...args) => { last = args; return receive(...args); });
  const origin = 'http://192.168.1.2:4318';
  const args = ['events', { group: '111' }, new AbortController().signal];
  assert.deepEqual((await callMac({ origin, key }, ...args)).items, []);
  assert.equal((await receive(...last)).status, 409);
  await assert.rejects(callMac({ origin, key: 'a'.repeat(64) }, ...args), /密钥不匹配/);
});

test('各提醒群独立补发，失败不前移，重载沿用上次位置', async t => {
  const mod = (await import('../modules/yizhi-campus-cats/index.mjs')).default;
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'qq-poll-'));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const now = { time: 10, id: '' }, next = { time: 11, id: 'nb_' + 'a'.repeat(64) };
  const settings = { live: false, origin: 'http://192.168.1.2:4318', key: 'b'.repeat(64), notify: '111,222' };
  let timer, fail = true;
  const delivered = [];
  const api = { settings: () => settings, every: (_, fn) => { timer = fn; }, onDispose() {}, on() {},
    dataDir: file => path.join(folder, file), log: { warn() {} },
    sendText: async group => {
      if (fail && group === 'group:111') throw Error('offline');
      delivered.push(group);
    }
  };
  t.mock.method(global, 'fetch', async (_, o) => {
    const { cursor } = JSON.parse(o.body);
    return Response.json(cursor?.time === 10 ? { cursor, items: [{ cursor: next, text: '新投稿' }] } : { cursor: cursor || now, items: [] });
  });
  mod.setup(api);
  settings.live = true;
  await timer();
  await timer();
  assert.deepEqual(delivered, ['group:222']);
  settings.live = false;
  mod.setup(api);
  fail = false;
  settings.live = true;
  await timer();
  await timer();
  assert.deepEqual(delivered, ['group:222', 'group:111']);
});

test('口语识猫走宿主模型，只传文本，拒绝模型直接写入或补造猫名', async () => {
  const { understand } = await import('../modules/yizhi-campus-cats/lib/understand.mjs');
  const text = '学校花名册里有这位吗？';
  const api = { ask: async payload => {
    assert.equal(payload.text, text);
    return '{"action":"recognize","index":null}';
  } };
  assert.deepEqual(await understand(text, api, true), { action: 'recognize', index: null });
  for (const reply of ['{"action":"submit","name":"示例橘猫"}', '{"action":"propose","name":"示例橘猫"}', '模型不可用']) {
    assert.equal((await understand(text, { ask: async () => reply }, true)).action, 'clarify');
  }
});

test('口语投稿须由同一管理员引用同一原图确认，确认前不取图', async () => {
  const mod = (await import('../modules/yizhi-campus-cats/index.mjs')).default;
  let handler, reads = 0;
  const replies = [];
  const api = { settings: () => ({ live: true, groups: '111', admins: '222,333' }), onDispose() {}, every() {},
    on(_, fn) { handler = fn; }, reply: (_, text) => replies.push(text),
    ask: async () => '{"action":"propose","name":"示例橘猫","location":"食堂","index":null}',
    native: async () => { reads++; throw Error('test stop'); } };
  mod.setup(api);
  const msg = { kind: 'group', groupId: '111', platform: 'qq', chatId: 'group:111', userId: '222', mentioned: true, replyId: '777', text: '食堂碰到的，给示例橘猫相册添一张呗' };
  await handler(msg);
  assert.match(replies.pop(), /示例橘猫.*食堂.*确认投稿/);
  await handler({ ...msg, text: '确认投稿', userId: '333' });
  await handler({ ...msg, text: '确认投稿', replyId: '888' });
  assert.equal(reads, 0);
  await handler({ ...msg, text: '确认投稿' });
  assert.equal(reads, 1);
});

test('自然群同条图文、隔人追问、引用他人、安静晒图和多笔投稿确认', async () => {
  const { listen } = await import('../modules/yizhi-campus-cats/lib/conversation.mjs');
  let handler, seq = 1000;
  const calls = [], replies = [], authors = new Map();
  const settings = { live: true, consent: true, groups: '1,2', naturalGroups: '1', admins: '11' };
  const api = { settings: () => settings, on: (_, f) => { handler = f; },
    reply: async (msg, text) => { replies.push({ msg, text }); return { message_id: ++seq }; },
    native: async (_, __, { message_id }) => ({ message_id, group_id: 1, sender: { user_id: authors.get(message_id) }, message: [{ type: 'image' }] }),
    core: { hub: { mediaBytes: async () => Buffer.from('photo') } } };
  listen(api, new AbortController().signal, async (_, action, p) => { calls.push({ action, ...p }); return { text: '好' }; });
  async function say(id, user, text, opts = {}) {
    if (opts.images?.length) authors.set(id,user);
    return handler({ groupId: '1', chatId: 'group:1', kind: 'group', userId: user, messageId: id, text, ...opts });
  }
  await say('20','11','[图片]好可爱',{images:[{}]});
  await say('21','12','[图片]这是谁呀？',{images:[{}]});
  await say('22','11','这是谁？');
  await say('23','11','这是谁？',{replyId:'21'});
  assert.deepEqual(calls.map(x=>[x.quote,x.author]), [['21','12'],['20','11'],['21','12']]);
  assert.equal(replies.length,3);
  await say('24','11','投稿给示例橘猫',{replyId:'20'});
  const prompt = String(seq);
  await say('25','11','投稿给奶盖',{replyId:'21'});
  await say('26','11','确认');
  assert.match(replies.at(-1).text,/多笔/);
  await say('27','12','确认',{replyId:prompt});
  assert.equal(calls.length,3);
  await say('28','11','确认',{replyId:prompt});
  assert.equal(calls.at(-1).command,'24');
  assert.equal(calls.at(-1).quote,'20');
  await say('29','11','确认');
  assert.equal(calls.at(-1).command,'25');
  assert.equal(calls.at(-1).name,'奶盖');
  await say('30','11','这是谁？',{groupId:'2',images:[{}]});
  assert.equal(calls.length,5);
});
