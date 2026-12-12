const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
test('相同在途公开请求共享一次云函数调用，完成后不缓存结果，失败后可重试',async()=>{
 let api,calls=0,next=deferred();
 vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'),'utf8'),{
  module:{set exports(value){api=value;}},require:name=>({'../config/env':{mode:'cloud'},'./cloud':{call:()=>{calls++;return next.promise;}},'./demo-data':{},'../utils/labels':{presentCat:x=>x}}[name])
 });
 const one=api.listCats(),two=api.listCats();await Promise.resolve();assert.equal(calls,1);
 next.resolve([{_id:'cat'}]);await Promise.all([one,two]);
 next=deferred();const fresh=api.listCats();await Promise.resolve();assert.equal(calls,2);next.reject(new Error('offline'));await assert.rejects(fresh,/offline/);
 next=deferred();const retry=api.listCats(),other=api.getCat('different');await Promise.resolve();assert.equal(calls,4);
 next.resolve([]);await Promise.all([retry,other]);
});

test('首页和选猫共用的图鉴读取会跨过首批档案，并恢复原来的更新时间顺序', async () => {
  let api;
  const calls = [];
  const early = Array.from({ length:30 }, (_, i) => ({ _id:`cat_${i}`, catalogUpdatedAt:'2026-10-01T00:00:00Z' }));
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'),'utf8'), {
    module:{ set exports(value) { api = value; } },
    require: name => ({
      '../config/env':{ mode:'cloud' }, './demo-data':{}, '../utils/labels':{ presentCat: x => x },
      './cloud':{ async call(_name, event) {
        calls.push([event.action, event.paged, event.cursor]);
        return event.cursor === null
          ? { items:early, nextCursor:'cat_29' }
          : { items:[{ _id:'cat_30', catalogUpdatedAt:'2026-11-01T00:00:00Z' }], nextCursor:null };
      } }
    })[name]
  });
  const [home, picker] = await Promise.all([api.listCats(), api.listCats()]);
  assert.equal(home.length, 31);
  assert.equal(home[0]._id, 'cat_30');
  assert.equal(home[0].catalogUpdatedAt, undefined);
  assert.deepEqual(home, picker);
  assert.deepEqual(calls, [['cats', true, null], ['cats', true, 'cat_29']]);
});

test('服务端分页游标重复时可以终止读取并重试', async () => {
  let api;
  let calls = 0;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'),'utf8'), {
    module:{ set exports(value) { api = value; } },
    require: name => ({
      '../config/env':{ mode:'cloud' }, './demo-data':{}, '../utils/labels':{ presentCat: x => x },
      './cloud':{ async call() { return ++calls < 3 ? { items:[], nextCursor:'repeated' } : { items:[{ _id:'cat' }], nextCursor:null }; } }
    })[name]
  });
  await assert.rejects(api.listCats(), /图鉴分页未推进/);
  assert.equal(calls, 2);
  assert.equal((await api.listCats())[0]._id, 'cat');
});

test('纯文字观察使用专用接口，相册及图片预览仍保持原接口',async()=>{
 let api;const calls=[];vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'),'utf8'),{module:{set exports(v){api=v;}},require:name=>({'../config/env':{mode:'cloud'},'./cloud':{async call(name,event){calls.push(event);return {items:[]};}},'./demo-data':{},'../utils/labels':{presentCat:x=>x}}[name])});
 await api.listRecords('cat','album',null,true);await api.listRecords('cat','observations',null,true);await api.listRecords('cat','album',null);await api.recordPreview('cat','album','photo');assert.deepEqual(calls.map(c=>c.action),['photoNotes','observationNotes','album','recordPreview']);
});

test('收藏更新摘要仅由收藏页按需请求，普通档案批量读取不增加统计',async()=>{
 let api;const calls=[];vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'),'utf8'),{module:{set exports(v){api=v;}},require:name=>({'../config/env':{mode:'cloud'},'./cloud':{async call(name,event){calls.push(event);return[];}},'./demo-data':{},'../utils/labels':{presentCat:x=>x}}[name])});
 await api.getCatsByIds(['one']);await api.getCatsByIds(['one'],true);
 assert.equal(calls[0].photoUpdates,undefined);assert.equal(calls[1].photoUpdates,true);assert.equal(calls[1].action,'catsByIds');
});

test('便利贴墙合并旧观察及照片文字，每路游标独立且耗尽后不重复读取', async () => {
  let api;
  const calls = [];
  const pages = {
    stickyNotes: [{ items: [{ _id: 'note', description: '留言', authorName: '校园猫友' }], nextCursor: null, catAvailable: true }],
    observations: [
      { items: [{ _id: 'old', description: '旧观察', images: ['https://example.test/checked'], observedAt: '2026-11-01', authorName: '同学' }], nextCursor: 'offset_20', catAvailable: true },
      { items: [{ _id: 'older', description: '更早的观察' }], nextCursor: null, catAvailable: true }
    ],
    photoNotes: [{ items: [{ _id: 'photo', description: '照片描述', discoveredAt: '2026-11-02' }, { _id: 'blank', description: ' ' }], nextCursor: null, catAvailable: true }]
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'), 'utf8'), {
    module: { set exports(value) { api = value; } },
    require: name => ({
      '../config/env': { mode: 'cloud' },
      './cloud': { async call(_name, event) {
        calls.push(event);
        if (event.action === 'noteWall') throw Object.assign(new Error('旧云函数'), { code: 'INVALID_ACTION' });
        return pages[event.action].shift();
      } },
      './demo-data': {}, '../utils/labels': { presentCat: row => row }
    }[name])
  });
  const first = await api.listNotes('cat');
  assert.deepEqual(Array.from(first.items, row => row._id), ['note', 'old', 'photo:photo']);
  assert.equal(first.items[1].images[0], 'https://example.test/checked');
  assert.equal(first.items[1].authorName, '同学');
  assert.equal(first.items[1].submittedAt, '2026-11-01');
  const second = await api.listNotes('cat', first.nextCursor);
  assert.equal(second.items[0]._id, 'older');
  assert.equal(second.nextCursor, null);
  assert.deepEqual(calls.map(row => row.action), ['noteWall', 'stickyNotes', 'observations', 'photoNotes', 'observations']);
  assert.equal(calls[4].cursor, 'offset_20');
});

test('便利贴合并任一路确认档案撤回即清空，读取失败整体报错以便重试', async () => {
  let api;
  let fail = false;
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'), 'utf8'), {
    module: { set exports(value) { api = value; } },
    require: name => ({
      '../config/env': { mode: 'cloud' },
      './cloud': { async call(_name, event) {
        if (fail) throw Error('offline');
        if (event.action === 'noteWall') throw Object.assign(new Error('旧云函数'), { code: 'INVALID_ACTION' });
        return { items: [{ _id: 'private', description: '不能再公开' }], nextCursor: null, catAvailable: event.action !== 'observations' };
      } },
      './demo-data': {}, '../utils/labels': { presentCat: row => row }
    }[name])
  });
  const result = await api.listNotes('cat');
  assert.equal(result.catAvailable, false);
  assert.equal(result.items.length, 0);
  fail = true;
  await assert.rejects(api.listNotes('cat'), /offline/);
});

test('新版便利贴墙每页只调用一次统一接口，继续使用服务端游标', async () => {
  let api;
  const calls = [];
  const cursor = 'wall_1791547200000.photo:a';
  vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/services/catalog'), 'utf8'), {
    module: { set exports(value) { api = value; } },
    require: name => ({
      '../config/env': { mode: 'cloud' }, './demo-data': {}, '../utils/labels': { presentCat: x => x },
      './cloud': { async call(_name, event) {
        calls.push([event.action, event.catId, event.cursor]);
        return event.cursor === null
          ? { items: [{ _id: 'note' }, { _id: 'photo:a' }], nextCursor: cursor, catAvailable: true }
          : { items: [{ _id: 'observation' }], nextCursor: null, catAvailable: true };
      } }
    })[name]
  });
  const first = await api.listNotes('cat');
  const next = await api.listNotes('cat', first.nextCursor);
  assert.deepEqual(first.items.map(row => row._id), ['note', 'photo:a']);
  assert.equal(next.items[0]._id, 'observation');
  assert.equal(next.nextCursor, null);
  assert.deepEqual(calls, [['noteWall', 'cat', null], ['noteWall', 'cat', cursor]]);
});
