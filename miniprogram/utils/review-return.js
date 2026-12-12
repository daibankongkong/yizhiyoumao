// 只在当前进程内传递处理结果提示，不缓存审核表单、联系方式或照片。
let latest = null;
function record(value) { latest = { type: value.type, id: value.id, message: value.message }; }
function take() { const value = latest; latest = null; return value; }
module.exports = { record, take };
