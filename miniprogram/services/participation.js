const config=require('../config/env');
const cloud=require('./cloud');
const auth=require('./auth');
const {dateLabel}=require('../utils/dates');
const {requestKey}=require('../utils/submission-draft');
async function invoke(action,payload,needsProfile) {
  if(config.mode!=='cloud')throw new Error('演示模式无法提交或读取个人参与记录');
  if(needsProfile&&!getApp().globalData.user)await auth.login();
  return cloud.call('participation',Object.assign({},payload,{action}));
}
function getParticipation(){return invoke('getParticipation',{},true);}
function applyVolunteer(payload){const fields=['requestKey','displayName','collegeGrade','availableTime','directions','introduction','reason'];return invoke('applyVolunteer',fields.reduce((out,key)=>Object.assign(out,{[key]:payload[key]}),{}),true);}
function submitFeedback(payload){return invoke('submitFeedback',{requestKey:payload.requestKey,category:payload.category,description:payload.description},true);}
function setRankingProfile(payload){return invoke('setRankingProfile',payload,true);}
function ranking(period){return invoke('ranking',{period},false);}
function announcement(id){return invoke('announcement',{id},false).then(item=>item?Object.assign({},item,{publishedLabel:dateLabel(item.publishedAt,true)}):null);}
function submissionKey(page,payload){const fingerprint=JSON.stringify(payload);if(page._payload!==fingerprint){page._payload=fingerprint;page._submissionKey=requestKey();}return page._submissionKey;}
function applicationView(item){return item?Object.assign({},item,{statusLabel:({pending:'待审核',approved:'已通过',rejected:'未通过'})[item.status]||'状态待确认',submittedLabel:dateLabel(item.submittedAt,true)}):null;}
function feedbackView(item){return Object.assign({},item,{statusLabel:({pending:'待处理',processing:'处理中',resolved:'已解决',closed:'已关闭'})[item.status]||'状态待确认',submittedLabel:dateLabel(item.submittedAt,true),categoryLabel:({bug:'使用问题',data_error:'资料纠错',suggestion:'改进建议',other:'其他'})[item.category]||'其他'});}
module.exports={getParticipation,applyVolunteer,submitFeedback,setRankingProfile,ranking,announcement,submissionKey,applicationView,feedbackView};
