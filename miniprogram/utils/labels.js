const { dateLabel } = require('./dates');
const { ADOPTION, publicCommunity } = require('./cat-community-data');
const sex = { male: '公猫', female: '母猫', unknown: '性别未知' };
const neuter = { yes: '已绝育', no: '未绝育', unknown: '绝育情况未知' };
const bodySize = { small: '偏小', medium: '适中', large: '偏大' };
const status = { active: '校园观察中', under_observation: '重点观察中', archived: '档案已归档', missing: '暂未发现', rescued: '救助跟进中', adopted: '已领养', deceased: '留在记忆里' };
function presentCat(cat) {
  return Object.assign({}, cat, {
    aliases: Array.isArray(cat.aliases) ? cat.aliases : [],
    aliasLabel: Array.isArray(cat.aliases) && cat.aliases.length ? cat.aliases.join('、') : '别名待补充',
    birthMonthLabel: /^\d{4}-(0[1-9]|1[0-2])$/.test(cat.birthMonth || '') ? cat.birthMonth.replace('-', '.') + '（估计）' : '出生月份待确认',
    adoptionLabel: (ADOPTION.find(a => a.value === cat.adoptionStatus) || ADOPTION[0]).label,
    community: cat.community || publicCommunity(null),
    name: cat.name || '名字待记录', coatColor: cat.coatColor || '毛色待记录',
    personalityTags: Array.isArray(cat.personalityTags) ? cat.personalityTags : [],
    sexLabel: sex[cat.sex] || sex.unknown, neuterLabel: neuter[cat.neuterStatus] || neuter.unknown,
    ageLabel: cat.ageEstimate || '年龄待记录', bodySizeLabel: bodySize[cat.bodySize] || '体型待记录',
    statusLabel: status[cat.status] || '状态待记录',
    firstRecordedLabel: dateLabel(cat.firstRecordedAt), lastSeenLabel: dateLabel(cat.lastSeenAt)
  });
}
module.exports = { presentCat };
