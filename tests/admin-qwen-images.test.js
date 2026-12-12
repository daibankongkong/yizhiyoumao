const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { embed, compare, DIMENSION, EMBEDDING_URL, VISION_URL } = require('../admin/lib/qwen-images');
function transport({ body = '{}', status = 200, timeout = false, size = 0 } = {}) {
  const calls = [];
  const request = (url, options, callback) => {
    const req = new EventEmitter(); req.destroy = () => {};
    req.end = data => {
      calls.push({ url, options, data }); queueMicrotask(() => {
        if (timeout) return req.emit('timeout');
        const response = new EventEmitter(); response.statusCode = status; response.resume = response.destroy = () => {};
        callback(response); response.emit('data', size ? Buffer.alloc(size) : Buffer.from(body)); response.emit('end');
      });
    }; return req;
  }; return { request, calls };
}
const key = 'synthetic-not-live-qwen-key', images = ['data:image/jpeg;base64,YQ==', 'data:image/jpeg;base64,Yg=='];
const vector = n => Array.from({ length: DIMENSION }, (_, i) => i === n ? 2 : 0);
test('官方千问图片向量协议使用独立图像、768维，按返回index重排并归一化', async () => {
  const h = transport({ body: JSON.stringify({ output: { embeddings: [{ index: 1, type: 'vl', embedding: vector(1) }, { index: 0, type: 'vl', embedding: vector(0) }] } }) });
  const output = await embed({ key, images }, h.request);
  assert.equal(output[0][0], 1); assert.equal(output[1][1], 1);
  const call = h.calls[0], body = JSON.parse(call.data);
  assert.equal(call.url, EMBEDDING_URL); assert.match(call.url, /^https:\/\/dashscope\.aliyuncs\.com\//);
  assert.equal(body.model, 'qwen3-vl-embedding'); assert.deepEqual(body.parameters, { dimension: 768, enable_fusion: false });
  assert.deepEqual(body.input.contents, images.map(image => ({ image })));
  assert.equal(call.options.headers.Authorization, 'Bearer ' + key);
});
test('千问图片向量缺项、重复index、非法维度与零向量均不能成为有效索引', async () => {
  for (const rows of [[], [{ index: 0, embedding: vector(0) }], [{ index: 0, embedding: vector(0) }, { index: 0, embedding: vector(1) }], [{ index: 0, embedding: [1] }, { index: 1, embedding: vector(0) }], [{ index: 0, embedding: Array(DIMENSION).fill(0) }, { index: 1, embedding: vector(0) }]]) {
    await assert.rejects(embed({ key, images }, transport({ body: JSON.stringify({ output: { embeddings: rows } }) }).request), { businessCode: 'AI_BAD_RESPONSE' });
  }
});
test('细节比较只传R参考与TARGET图像，截断结果不能宣称成功', async () => {
  const result = { isCat: true, quality: 'clear', comparisons: [{ reference: 'R1', evidence: 'insufficient' }] };
  const h = transport({ body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(result) } }] }) });
  assert.deepEqual(await compare({ key, model: 'qwen3.8-max', target: images[0], images: [images[1]] }, h.request), result);
  assert.equal(h.calls[0].url, VISION_URL);
  const body = JSON.parse(h.calls[0].data); assert.equal(body.enable_thinking, false);
  assert.deepEqual(body.messages[0].content.filter(c => c.type === 'image_url').map(c => c.image_url.url), [images[1], images[0]]);
  for (const finish_reason of ['length', 'content_filter']) await assert.rejects(compare({ key, model: 'qwen3.8-max', target: images[0], images }, transport({ body: JSON.stringify({ choices: [{ finish_reason, message: { content: JSON.stringify(result) } }] }) }).request), { businessCode: 'AI_BAD_RESPONSE' });
});
test('千问网络、限流、鉴权、超时与错误响应不会把密钥或原始报错返回前端', async () => {
  for (const setup of [{ status: 401 }, { status: 403 }, { status: 429 }, { status: 500 }, { body: key }, { timeout: true }, { size: 524289 }]) {
    await assert.rejects(embed({ key, images }, transport(setup).request), error => { assert.match(error.businessCode, /^AI_/); assert.ok(!error.message.includes(key)); return true; });
  }
  await assert.rejects(embed({ key, images: ['https://untrusted.example/photo.jpg'] }, () => { throw Error('must not call'); }), { businessCode: 'AI_IMAGE_INVALID' });
});

test('千问平台密钥只发送到所选平台，视觉和向量均使用小程序同款域名', async () => {
  const h = transport({ body: JSON.stringify({ output: { embeddings: [{ index: 0, embedding: vector(0) }] } }) });
  await embed({ key, provider: 'qwen-platform', images: [images[0]] }, h.request);
  assert.equal(h.calls[0].url, 'https://maas.qianwenaiapi.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding');
  const v = transport({ body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ isCat: null, quality: 'unclear', comparisons: [] }) } }] }) });
  await compare({ key, provider: 'qwen-platform', model: 'qwen3.8-flash', target: images[0], images: [images[1]] }, v.request);
  assert.equal(v.calls[0].url, 'https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions');
  const rejected = transport({ status: 401 });
  await assert.rejects(embed({ key, provider: 'qwen-platform', images }, rejected.request), e => e.httpStatus === 401 && e.message.includes('图片检索') && e.message.includes('maas.qianwenaiapi.com') && !e.message.includes(key));
  assert.equal(rejected.calls.length, 1); // Never retry a credential at another host.
  const invalid = transport();
  await assert.rejects(embed({ key, provider: 'https://other.example', images }, invalid.request));
  assert.equal(invalid.calls.length, 0);
});

test('403与401分别报告权限/鉴权，诊断明确失败阶段和模型而不反射原始响应', async () => {
  await assert.rejects(embed({ key, images }, transport({ status: 401 }).request), e => e.businessCode === 'AI_AUTH_ERROR' && e.message.includes('qwen3-vl-embedding') && e.message.includes('HTTP 401'));
  await assert.rejects(compare({ key, model: 'qwen3.8-flash', target: images[0], images }, transport({ status: 403 }).request), e => e.businessCode === 'AI_ACCESS_DENIED' && e.message.includes('视觉对比') && e.message.includes('qwen3.8-flash') && e.message.includes('HTTP 403'));
});

test('配置验证先核对图片检索，再核对视觉，两步均沿用所选平台', async () => {
  const { verifyConfiguration } = require('../admin/setup-qwen');
  const calls = [], logs = [], config = { key, model: 'qwen3.8-flash', provider: 'qwen-platform' };
  await verifyConfiguration(config, images[0], {
    embed: async input => { calls.push(['embedding', input.provider]); },
    compare: async input => { calls.push(['vision', input.provider]); }, log: message => logs.push(message)
  });
  assert.deepEqual(calls, [['embedding', 'qwen-platform'], ['vision', 'qwen-platform']]);
  assert.ok(!logs.join(' ').includes(key)); assert.ok(logs.some(s => s.includes('[2/2]')));
  let visionCalls = 0;
  await assert.rejects(verifyConfiguration(config, images[0], { embed: async () => { throw Error('synthetic failure'); }, compare: async () => visionCalls++, log: () => {} }));
  assert.equal(visionCalls, 1);
});

test('列表遮罩密钥在本机拦截，不发送请求、不保存、不在错误中回显', async () => {
  const { validateKey } = require('../admin/lib/qwen-config');
  const { verifyConfiguration } = require('../admin/setup-qwen');
  for (const masked of ['sk-ws-synthetic****masked-value', 'sk-ws-synthetic...masked-value', 'sk-ws-synthetic…masked-value']) {
    assert.throws(() => validateKey(masked), e => e.businessCode === 'AI_KEY_MASKED' && !e.message.includes(masked));
    const h = transport();
    await assert.rejects(embed({ key: masked, images }, h.request), { businessCode: 'AI_KEY_MASKED' });
    let calls = 0;
    await assert.rejects(verifyConfiguration({ key: masked, provider: 'qwen-platform', model: 'qwen3.8-flash' }, images[0], { embed: async () => calls++, compare: async () => calls++, log: () => {} }), { businessCode: 'AI_KEY_MASKED' });
    assert.equal(h.calls.length, 0); assert.equal(calls, 0);
  }
});

test('403响应提取已知供应商错误码，区分模型权限、免费额度和计费限制，不回显原始报文', async () => {
  for (const [code, hint] of [['Model.AccessDenied', '业务空间'], ['AllocationQuota.FreeTierOnly', '免费额度'], ['Arrearage', '计费状态']]) {
    const h = transport({ status: 403, body: JSON.stringify({ code, message: 'untrusted response echoes ' + key }) });
    await assert.rejects(embed({ key, provider: 'qwen-platform', images }, h.request), e => {
      assert.equal(e.providerCode, code); assert.ok(e.message.includes(code)); assert.ok(e.message.includes(hint));
      assert.ok(!e.message.includes(key)); assert.ok(!e.message.includes('untrusted response')); return true;
    });
  }
  for (const body of [JSON.stringify({ error: { code: key, message: key } }), key, 'x'.repeat(17000)]) {
    await assert.rejects(embed({ key, images }, transport({ status: 403, body }).request), e => e.httpStatus === 403 && !e.message.includes(key));
  }
});

test('向量403后仍独立核验视觉，能确认同一密钥的可用范围；401停止且不回显敏感异常', async () => {
  const { verifyConfiguration } = require('../admin/setup-qwen');
  const config = { key, provider: 'qwen-platform', model: 'qwen3.8-max' }, logs = []; let calls = 0;
  await assert.rejects(verifyConfiguration(config, images[0], {
    embed: async () => { throw Object.assign(Error('模型权限受限'), { businessCode: 'AI_ACCESS_DENIED', httpStatus: 403 }); },
    compare: async () => { calls++; }, log: message => logs.push(message)
  }), e => e.businessCode === 'AI_CONFIGURATION_INCOMPLETE' && e.message.includes('视觉对比已通过'));
  assert.equal(calls, 1); assert.ok(logs.some(s => s.includes('[2/2] 视觉对比验证通过')));
  calls = 0;
  await assert.rejects(verifyConfiguration(config, images[0], {
    embed: async () => { throw Object.assign(Error(key), { businessCode: 'AI_AUTH_ERROR', httpStatus: 401 }); },
    compare: async () => calls++, log: () => {}
  }), e => e.businessCode === 'AI_AUTH_ERROR' && !e.message.includes(key));
  assert.equal(calls, 0);
});
