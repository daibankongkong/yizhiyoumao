function fail(message) { throw Object.assign(new Error(message), { businessCode: 'INVALID_ARGUMENT' }); }
function text(value, limit, label) {
  if (typeof value !== 'string' || value.length > limit || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) fail(label + '格式不正确或过长');
  return value.trim();
}
function validDate(value) {
  const date = String(value || '').replace(/\./g, '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('请选择完整日期');
  const stamp = new Date(date + 'T00:00:00Z');
  if (!Number.isFinite(stamp.getTime()) || stamp.toISOString().slice(0, 10) !== date || Number(date.slice(0,4)) < 2000) fail('日期不正确');
  return date;
}
function release(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row) || (row.body === undefined && (!Array.isArray(row.changes) || row.changes.some(value=>typeof value!=='string')))) fail('版本记录格式不正确');
  const version = text(row.version, 40, '版本号'), body = text(row.body === undefined ? (row.changes || []).join('\n') : row.body, 3000, '更新内容');
  if (!version || !body) fail('请填写版本号和更新内容');
  return { version, date: validDate(row.date), status: text(row.status || '', 30, '版本状态'), changes: body.split('\n').map(s=>s.trim()).filter(Boolean) };
}
function amountCents(value) {
  const amount = String(value || '').trim();
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(amount)) fail('金额需大于0，最多保留两位小数');
  const parts=amount.split('.'), cents=Number(parts[0])*100+Number((parts[1] || '').padEnd(2,'0'));
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 999999999) fail('金额超出可登记范围');
  return cents;
}
function amountLabel(cents) { return (cents/100).toFixed(2); }
function support(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) fail('投喂记录格式不正确');
  const nickname=text(row.nickname || '', 40, '公开昵称') || '匿名';
  const cents=row.amountCents === undefined ? amountCents(row.amount) : row.amountCents;
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > 999999999) fail('金额格式不正确');
  return { date:validDate(row.date), nickname, amountCents:cents };
}
function parseReleases(raw, fallback) {
  if (!raw) return (fallback || []).map(row=>Object.assign({},row));
  return String(raw).split(/\n\s*\n/).map(block=>{const lines=block.trim().split('\n'),head=lines.shift().split('|').map(s=>s.trim());return {version:head[0],date:head[1] || '',status:head[2] || '',changes:lines.filter(Boolean)};}).filter(row=>row.version);
}
function releasesText(rows) { return rows.map(row=>row.version+' | '+row.date+(row.status?' | '+row.status:'')+'\n'+row.changes.join('\n')).join('\n\n'); }
function parseSupport(raw) {
  const rows=[], legacy=[];
  String(raw || '').split('\n').map(s=>s.trim()).filter(Boolean).forEach(line=>{
    const m=/^(\d{4}[.-]\d{2}[.-]\d{2})\s+(.+?)\s+(\d+(?:\.\d{1,2})?)\s*元?$/.exec(line);
    if(m){try{rows.push(support({date:m[1],nickname:m[2],amount:m[3]}));return;}catch(_) { /* 原文保留，不能猜金额。 */ }}
    legacy.push(line);
  });
  return {rows,legacy};
}
function supportText(rows, legacy) { return (legacy || []).concat(rows.map(row=>row.date+' '+row.nickname+' '+amountLabel(row.amountCents)+'元')).join('\n'); }
function arrays(input, out) {
  if (input.releaseItems !== undefined) {
    if (!Array.isArray(input.releaseItems) || input.releaseItems.length > 60) fail('版本日志最多60条');
    out.releaseItems=input.releaseItems.map(release);
    if(new Set(out.releaseItems.map(row=>row.version)).size !== out.releaseItems.length) fail('版本号不能重复');
    out.releaseNotes=releasesText(out.releaseItems);
  }
  if (input.supportItems !== undefined) {
    if (!Array.isArray(input.supportItems) || input.supportItems.length > 200) fail('投喂记录最多200条');
    out.supportItems=input.supportItems.map(support);
    if (!Array.isArray(input.supportLegacyLines || []) || (input.supportLegacyLines || []).length > 200) fail('旧记录格式不正确');
    out.supportLegacyLines=(input.supportLegacyLines || []).map(line=>text(line,500,'旧记录'));
    out.supportRecords=supportText(out.supportItems,out.supportLegacyLines);
  }
  return out;
}
module.exports={release,support,amountCents,amountLabel,validDate,parseReleases,releasesText,parseSupport,supportText,arrays};
