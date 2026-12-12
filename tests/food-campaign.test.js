const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const routes = require('../miniprogram/config/routes');
const fixtures = require('../miniprogram/pages/food-campaign/preview');

function harness(version = 'release', mode = 'cloud') {
  let page;
  const calls = [];
  let serverResult={version:0,content:require('../cloud-shared/food-campaign-data').defaults(),effectivePhase:'preparing'}, readError=null;
  const deps = {
    '../../utils/submission-availability': { watchSubmissionAvailability: page => page },
    '../../config/env': { mode }, '../../config/food-campaign': require('../miniprogram/config/food-campaign'),
    '../../config/routes': routes, '../../utils/navigation': { navigate: url => calls.push(['navigate', url]) }, './preview': fixtures,
    '../../services/food-campaign': {read:async()=>{if(readError)throw readError;return serverResult;}},
    '../../utils/food-campaign-data':require('../cloud-shared/food-campaign-data')
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/pages/food-campaign/index'), 'utf8'), {
    Page: value => { page = value; }, require: name => { assert.ok(name in deps); return deps[name]; },
    wx: { getAccountInfoSync: () => ({ miniProgram: { envVersion: version } }), pageScrollTo: options => calls.push(['scroll', options]), showToast: options => calls.push(['toast', options]) }
  });
  page.data = structuredClone(page.data);
  page.setData = patch => Object.assign(page.data, patch);
  return { page, calls, result:value=>{serverResult=value;}, fail:value=>{readError=value;} };
}

test('正式版和体验版不能通过链接伪造领取凭证', () => {
  for (const version of ['release', 'trial']) {
    const { page, calls } = harness(version);
    page.onLoad({ preview: '1', state: 'ready' });
    page.changePreviewState({ currentTarget: { dataset: { state: 'ready' } } });
    page.primaryAction();
    assert.equal(page.data.preview, false);
    assert.equal(page.data.progress.state, 'preparing');
    assert.equal(page.data.progress.ticket, undefined);
    assert.equal(page.data.progress.remaining, null);
    assert.equal(calls.length, 0);
  }
});
test('开发版必须显式请求演示，不能自动显示示例奖励', () => {
  const { page } = harness('develop');
  page.onLoad({ state: 'ready' });
  assert.equal(page.data.preview, false);
  assert.equal(page.data.progress.state, 'preparing');
});
test('演示投稿按钮不会进入真实投稿或写入奖励，凭证按钮定位到凭证', () => {
  const { page, calls } = harness('develop');
  page.onLoad({ preview: '1', state: 'open' });
  page.primaryAction();
  assert.equal(calls[0][0], 'toast');
  page.changePreviewState({ currentTarget: { dataset: { state: 'ready' } } });
  page.primaryAction();
  assert.equal(calls[1][0], 'scroll');
  assert.equal(calls[1][1].selector, '#reward-ticket');
  assert.ok(!calls.some(call => call[0] === 'navigate'));
});
test('筹备期仅保留既有投稿与审核记录路径，不授予奖励', () => {
  const { page, calls } = harness();
  page.onLoad();
  page.openDailyUpload(); page.openUploads();
  assert.deepEqual(calls, [['navigate', routes.submission_entry], ['navigate', routes.my_uploads]]);
});
test('未知库存与耗尽库存区分，演示错误可重试，非法状态不生效', () => {
  const { page } = harness('develop');
  page.onLoad({ preview: '1', state: 'error' });
  assert.equal(page.data.progress.remaining, null);
  page.primaryAction();
  assert.equal(page.data.progress.state, 'open');
  page.changePreviewState({ currentTarget: { dataset: { state: 'soldout' } } });
  assert.equal(page.data.progress.remaining, 0);
  page.changePreviewState({ currentTarget: { dataset: { state: '__proto__' } } });
  assert.equal(page.data.progress.state, 'soldout');
});

test('普通活动页读取云端编辑内容，计划数量不冒充剩余库存，征集中进入既有投稿',async()=>{
 const h=harness();h.page.onLoad();h.result({version:2,effectivePhase:'open',content:{...require('../cloud-shared/food-campaign-data').defaults(),title:'云端活动',total:50,eligibility:'现场核对'}});await h.page.onShow();assert.equal(h.page.data.campaign.title,'云端活动');assert.equal(h.page.data.campaign.total,50);assert.equal(h.page.data.progress.remaining,null);assert.equal(h.page.data.progress.ticket,undefined);h.page.primaryAction();assert.equal(h.calls.at(-1)[1],routes.submission_entry);
});
test('读取失败不显示假库存或领取凭证，重试后采用最新配置',async()=>{
 const h=harness();h.page.onLoad();h.fail(Error('读取失败'));await h.page.onShow();assert.equal(h.page.data.progress.state,'error');assert.equal(h.page.data.campaign.total,null);assert.equal(h.page.data.progress.ticket,undefined);h.fail(null);await h.page.primaryAction();assert.equal(h.page.data.progress.state,'preparing');assert.equal(h.page.data.error,'');
});
