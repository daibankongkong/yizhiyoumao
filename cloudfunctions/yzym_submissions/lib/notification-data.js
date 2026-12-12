const TYPES = Object.freeze({
  photos: { table:'cat_photos', target:'photo', label:'猫咪照片', permission:'photo.review' },
  newCats: { table:'new_cat_reports', target:'new_cat_report', label:'新猫线索', permission:'newCat.review' },
  observations: { table:'observations', target:'observation', label:'观察记录', permission:'observation.review' }
});
function validTemplate(value) {
  if(!value || !/^[A-Za-z0-9_-]{20,200}$/.test(value.templateId || '') || !value.fields || Array.isArray(value.fields))return false;
  const fields=Object.entries(value.fields);
  return fields.length>=2 && fields.length<=5 && fields.every(([key,source])=>
    /^(time|date)[1-9][0-9]?$/.test(key) ? source==='eventTime' : /^number[1-9][0-9]?$/.test(key) ? source==='notificationCount' : /^phrase[1-9][0-9]?$/.test(key) ? source==='result' :
    /^thing[1-9][0-9]?$/.test(key) && ['recordType','result','summary','taskSummary'].includes(source));
}
const ready=(config,kind)=>config.enabled===true && ['formal','trial','developer'].includes(config.miniprogramState) && ['reviewResult','reviewQueue'].includes(kind) && validTemplate(config[kind]);
function chinaTime(value,withSeconds=false) {
  const date=new Date(value instanceof Date ? value.getTime()+8*3600000 : Date.now()+8*3600000),pad=n=>String(n).padStart(2,'0');
  return date.getUTCFullYear()+'-'+pad(date.getUTCMonth()+1)+'-'+pad(date.getUTCDate())+' '+pad(date.getUTCHours())+':'+pad(date.getUTCMinutes())+(withSeconds?':'+pad(date.getUTCSeconds()):'');
}
function content(config,job,source) {
  const result=job.channel==='reviewQueue'?'待审核':job.decision==='approved'?'审核通过':'审核未通过';
  const eventAt=job.channel==='reviewQueue'?source.submittedAt:source.reviewedAt;
  // 每个投递任务对应一条投稿；数量指本条消息中的事项数，不冒充全部待办总数。
  const values={recordType:TYPES[job.recordType].label,result,eventTime:chinaTime(eventAt),notificationCount:'1',
    taskSummary:TYPES[job.recordType].label+'待审核（本次1条）',
    summary:job.channel==='reviewQueue'?'有新记录等待核对':job.decision==='approved'?'感谢参与校园猫咪记录':'请进入小程序查看审核说明'};
  return Object.fromEntries(Object.entries(config[job.channel].fields).map(([key,name])=>[key,{value:key.startsWith('date')?chinaTime(eventAt,true):key.startsWith('time') || key.startsWith('number')?values[name]:Array.from(values[name]).slice(0,key.startsWith('phrase')?5:20).join('')}])) ;
}
function page(job) {
  if (job.channel === 'reviewQueue') return 'pages/volunteer-center/index';
  const route = 'pages/my-uploads/index';
  if (!Object.prototype.hasOwnProperty.call(TYPES, job.recordType)) return route;
  // 旧客户端可继续打开便利贴列表，新客户端会读取同一路由的记录编号。
  const observation = job.recordType === 'observations';
  const target = observation ? 'pages/my-observations/index' : route + '?type=' + job.recordType;
  const separator = observation ? '?' : '&';
  return typeof job.recordId === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(job.recordId)
    ? target + separator + 'id=' + encodeURIComponent(job.recordId) : target;
}
module.exports={TYPES,validTemplate,ready,chinaTime,content,page};
