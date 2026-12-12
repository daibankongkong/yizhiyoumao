const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
test('漏填定位按字段在页面的实际位置滚动，已卸载不滚动',()=>{
 const moves=[],mod={exports:{}};vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/utils/form-validation'),'utf8'),{module:mod,wx:{pageScrollTo:p=>moves.push(p)}});
 let selected,callback;const host={_alive:true,createSelectorQuery(){return{select(s){selected=s;return this;},boundingClientRect(){return this;},selectViewport(){return this;},scrollOffset(){return this;},exec(fn){callback=fn;}};}};
 mod.exports.scrollToField(host,'#field-location');callback([{top:300},{scrollTop:500}]);assert.equal(selected,'#field-location');assert.equal(moves[0].scrollTop,776);
 host._alive=false;callback([{top:300},{scrollTop:500}]);assert.equal(moves.length,1);
});
test('折叠的时间和描述缺项先展开再定位，不清空已填资料',()=>{
 let definition;const scrolls=[];vm.runInNewContext(fs.readFileSync(require.resolve('../miniprogram/components/submission-fields/index.js'),'utf8'),{Component:d=>definition=d,require:()=>({scrollToField:(host,selector)=>scrolls.push(selector)})});
 const c={...definition.methods,data:{...definition.data,description:'保留',date:'2026-11-03'},setData(p,done){Object.assign(this.data,p);if(done)done();}};
 c.reveal('date','时间需要调整');assert.equal(c.data.detailsOpen,true);assert.equal(c.data.description,'保留');assert.equal(scrolls[0],'#field-date');assert.equal(c.data.validationMessage,'时间需要调整');
});
