const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function setup(version = 0) {
  const user = { userId: 'reader', nickname: '校园观察者', profileVersion: version };
  const state = { user, cloudReady: true };
  const storage = new Map();
  const visits = [];
  const deps = {
    '../../services/auth': { login: async () => user },
    '../../services/profile': { getProfile: async () => user },
    '../../config/routes': { me: '/pages/me/index' },
    '../../utils/navigation': { navigate: async route => { visits.push(route); return true; } }
  };
  let definition;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/profile-welcome/index'), 'utf8'), {
    Component: component => { definition = component; }, require: name => deps[name],
    getApp: () => ({ globalData: state }),
    wx: { getStorageSync: key => storage.get(key), setStorageSync: (key, value) => storage.set(key, value) }
  });
  const component = { ...definition.methods, data: { visible: false }, setData(value) { Object.assign(this.data, value); } };
  return { component, state, storage, visits };
}

test('首次设置从首页进入当前账号的个人资料，跳过后可继续浏览', async () => {
  const h = setup();
  await h.component.checkProfile();
  assert.equal(h.component.data.visible, true);
  await h.component.setup();
  assert.deepEqual(h.visits, ['/pages/me/index']);
  assert.equal(h.state.setupProfileFor, 'reader');
  assert.equal(h.storage.get('yzym-profile-welcome-reader'), true);
  const skip = setup();
  await skip.component.checkProfile();
  skip.component.dismiss();
  await skip.component.checkProfile();
  assert.equal(skip.component.data.visible, false);
  assert.deepEqual(skip.visits, []);
});

test('保留默认昵称但已经保存过资料的用户不再收到首次设置提示', async () => {
  const h = setup(1);
  await h.component.checkProfile();
  assert.equal(h.component.data.visible, false);
});
