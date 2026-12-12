const PHASES = [
  { value: 'preparing', label: '筹备中' }, { value: 'open', label: '征集中' },
  { value: 'paused', label: '已暂停' }, { value: 'ended', label: '已结束' }
];
const TEXT_FIELDS = { title: 40, rewardName: 60, rewardSpec: 200, eligibility: 700, pickup: 500 };
function defaults() {
  return { phase: 'preparing', entryVisible: true, title: '投稿领猫粮', rewardName: '猫粮试吃装', rewardSpec: '', startDate: '', endDate: '', total: null, eligibility: '', pickup: '', rules: [
    { title: '记录真实的校园猫咪', body: '欢迎自己拍摄的猫咪照片和新猫线索，请填写发现地点与大致拍摄时间。' },
    { title: '投稿先审核，再确认资格', body: '领取条件与安排以本页公布的规则为准。投稿审核通过后，由志愿者核对领取资格。' },
    { title: '到场出示本人投稿记录', body: '请按照公布的领取时间和地点，由工作人员核对本人投稿记录后发放。' },
    { title: '温柔记录，不打扰它', body: '保持距离，不追赶、不惊扰猫咪；请勿为了拍照强行抱猫或聚集围观。' }
  ] };
}
function fail(message) { throw Object.assign(new Error(message), { code: 'INVALID_ARGUMENT' }); }
function text(value, max, label) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)) fail(label + '格式不正确或超出长度限制');
  return value.trim();
}
function validDate(value) {
  return typeof value === 'string' && /^20\d{2}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
}
function validate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail('活动内容格式不正确');
  const out = {};
  for (const key of Object.keys(TEXT_FIELDS)) out[key] = text(input[key], TEXT_FIELDS[key], ({ title:'活动名称',rewardName:'奖励名称',rewardSpec:'猫粮规格',eligibility:'领取条件',pickup:'领取安排' })[key]);
  if (!out.title || !out.rewardName) fail('请填写活动名称和奖励名称');
  if (!PHASES.some(item => item.value === input.phase)) fail('请选择有效的活动状态');
  out.phase = input.phase;
  if (typeof input.entryVisible !== 'boolean') fail('首页入口开关无效');
  out.entryVisible = input.entryVisible;
  for (const key of ['startDate','endDate']) {
    if (input[key] !== '' && !validDate(input[key])) fail('请填写有效的活动日期');
    out[key] = input[key];
  }
  if (out.startDate && out.endDate && out.endDate < out.startDate) fail('结束日期不能早于开始日期');
  if (input.total !== null && (!Number.isSafeInteger(input.total) || input.total < 0 || input.total > 1000000)) fail('计划份数须为0至1000000的整数，未定时留空');
  out.total = input.total;
  if (!Array.isArray(input.rules) || input.rules.length < 1 || input.rules.length > 8) fail('活动规则须有1至8条');
  out.rules = input.rules.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('活动规则格式无效');
    const title = text(row.title, 40, '规则标题'), body = text(row.body, 700, '规则正文');
    if (!title || !body) fail('请补全每条规则的标题和正文');
    return { title, body };
  });
  if (out.phase === 'open' && (!out.startDate || !out.endDate || !out.rewardSpec || !out.eligibility || !out.pickup || !out.total)) fail('开始征集前，请补全活动日期、规格、计划份数、领取条件和领取安排');
  return out;
}
function effectivePhase(content, now = Date.now()) {
  if (content.phase !== 'open') return content.phase;
  const today = new Date(now + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
  if (!validDate(content.startDate) || !validDate(content.endDate)) return 'preparing';
  if (today < content.startDate) return 'scheduled';
  return today > content.endDate ? 'ended' : 'open';
}
function present(content) {
  return Object.assign({}, content, {
    rewardSpec: content.rewardSpec || '品牌与规格待公布',
    period: content.startDate && content.endDate ? content.startDate + ' 至 ' + content.endDate + '（北京时间）' : '活动时间待公布',
    eligibility: content.eligibility || '领取条件将在活动开始前公布',
    pickup: content.pickup || '领取地点与时间待公布'
  });
}
function progress(phase, content) {
  const states = {
    preparing: { label:'活动筹备中',title:'好事正在准备中',note:'猫粮份数、参与条件和领取安排，会在这里公布。',action:'活动即将开始',disabled:true,step:-1 },
    scheduled: { label:'活动未开始',title:'还没到投稿时间',note:'请在公布的活动日期内参与，提前的日常投稿不会自动取得领取资格。',action:'活动尚未开始',disabled:true,step:-1 },
    open: { label:'活动征集中',title:'记录一次相遇，参与本期征集',note:content.eligibility,action:'去投稿',disabled:false,step:0 },
    paused: { label:'活动已暂停',title:'本期活动暂时歇一歇',note:'当前暂停新增活动投稿，请留意后续安排。',action:'查看我的投稿',disabled:false,step:-1 },
    ended: { label:'活动已结束',title:'本期征集已结束，感谢你的记录',note:'如有尚未领取的奖励，请按公布的安排联系现场工作人员核对。',action:'查看我的投稿',disabled:false,step:-1 }
  };
  return Object.assign({ state:phase,remaining:null,total:content.total }, states[phase] || states.preparing);
}
module.exports = { PHASES, TEXT_FIELDS, defaults, validate, validDate, effectivePhase, present, progress };
