const test=require('node:test'),assert=require('node:assert/strict');
const {orderCats,shuffled}=require('../miniprogram/utils/cat-order');
const cats=['a','b','c','d'].map(_id=>({_id,name:_id}));
test('刷新洗牌不改源列表且不丢失或重复猫咪，搜索筛选可沿用同一顺序',()=>{
 const order=orderCats(cats,[],true,()=>0);assert.deepEqual(cats.map(c=>c._id),['a','b','c','d']);assert.deepEqual(new Set(order.map(c=>c._id)),new Set(cats.map(c=>c._id)));assert.notDeepEqual(order,cats);
 assert.deepEqual(shuffled([],()=>0),[]);assert.deepEqual(shuffled([cats[0]],()=>0),[cats[0]]);
});
test('静默核验保持已展示顺序，删除记录消失，新猫加入且沿用最新资料',()=>{
 const newest=[{_id:'a',name:'新名字'},cats[2],{_id:'e',name:'新猫'}];const order=orderCats(newest,['d','c','b','a'],false,()=>0);
 assert.deepEqual(order.map(c=>c._id),['c','a','e']);assert.equal(order[1].name,'新名字');assert.equal(order.length,3);
});
test('主动换序抽到相同排列时也会变化，空列表和单猫无需换序',()=>{
 const ids=cats.map(cat=>cat._id);
 const next=orderCats(cats,ids,true,()=>.999);
 assert.notDeepEqual(next.map(cat=>cat._id),ids);
 assert.deepEqual(new Set(next.map(cat=>cat._id)),new Set(ids));
 assert.deepEqual(cats.map(cat=>cat._id),ids);
 assert.deepEqual(orderCats([],[],true),[]);
 assert.deepEqual(orderCats([cats[0]],['a'],true),[cats[0]]);
});
