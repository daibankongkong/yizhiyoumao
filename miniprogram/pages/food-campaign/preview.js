// 仅在 demo 模式或开发版显式 preview=1 时使用。示例不读写真实投稿与奖励。
const choices = [
  { value: 'preparing', label: '筹备中' }, { value: 'open', label: '可参与' },
  { value: 'pending', label: '审核中' }, { value: 'rejected', label: '未通过' },
  { value: 'ready', label: '待领取' }, { value: 'claimed', label: '已领取' },
  { value: 'soldout', label: '已领完' }, { value: 'ended', label: '已结束' },
  { value: 'error', label: '读取失败' }
];
const states = {
  preparing: { label: '活动筹备中', title: '好事正在准备中', note: '猫粮份数、参与条件和领取安排，会在这里公布。', action: '活动即将开始', disabled: true, step: -1 },
  open: { label: '活动进行中', title: '第一张照片，从你开始', note: '活动期内的首次有效投稿审核通过后，可领取一份猫粮试吃装。', action: '去投稿，记录一次相遇', step: 0 },
  pending: { label: '活动进行中', title: '投稿收到了，等待审核', note: '审核结果可在“我的记录”查看。奖励资格还在确认中。', action: '查看投稿进度', step: 1 },
  rejected: { label: '活动进行中', title: '这次投稿需要调整', note: '示例原因：照片较模糊，暂时无法确认猫咪。请换一张清晰的原创照片。', action: '调整后重新投稿', step: 0, warning: true },
  ready: { label: '活动进行中', title: '你的猫粮，等你来领', note: '投稿已通过，已为你保留一份试吃装。请按凭证上的安排到场领取。', action: '查看领取凭证', step: 2, ticket: true },
  claimed: { label: '活动进行中', title: '猫粮已领取，谢谢你的记录', note: '本次奖励已领取，欢迎继续为校园猫咪留下新的照片。', action: '查看我的投稿', step: 3, ticket: true },
  soldout: { label: '奖励已领完', title: '这次猫粮已经领完啦', note: '谢谢大家的参与。仍可继续日常投稿，本次不再新增领取资格。', action: '查看我的投稿', step: -1 },
  ended: { label: '活动已结束', title: '相遇会继续，记录也是', note: '本期投稿活动已结束，感谢每一位校园观察者。', action: '查看我的投稿', step: -1 },
  error: { label: '状态待更新', title: '活动信息暂时没读到', note: '暂时无法核对库存和领取资格，请重试后再查看。', action: '重新读取', step: -1, warning: true }
};
function sample(state) {
  const selected = choices.some(choice => choice.value === state) ? state : 'open';
  return Object.assign({ state: selected, remaining: selected === 'preparing' || selected === 'error' ? null : selected === 'soldout' ? 0 : 32, total: selected === 'preparing' || selected === 'error' ? null : 50 }, states[selected]);
}
module.exports = { choices, sample };
