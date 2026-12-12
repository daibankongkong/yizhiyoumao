const cloud = require('./cloud');
const model = require('../utils/food-campaign-data');
let snapshot = null, pending = null, generation = 0;
const copy = value => JSON.parse(JSON.stringify(value));
function normalize(result) {
  if (!result || !Number.isSafeInteger(result.version) || result.version < 0) throw new Error('活动信息格式不正确，请重试');
  return Object.assign({}, result, { content:model.validate(result.content) });
}
function read(options = {}) {
  if (!options.fresh && snapshot && Date.now() - snapshot.at < 30000) return Promise.resolve(copy(snapshot.value));
  if (pending) return pending.then(copy);
  const current = generation;
  const request = cloud.call('publicData', { action:'foodCampaign' }).then(normalize).then(value => { if (generation === current) snapshot = { at:Date.now(),value }; return value; });
  pending = request;
  request.then(() => { if (pending === request) pending = null; }, () => { if (pending === request) pending = null; });
  return request.then(copy);
}
function invalidate() { generation++; snapshot = null; pending = null; }
function editor() { return cloud.call('volunteerGateway', { action:'getFoodCampaign' }).then(normalize); }
function save(payload) { return cloud.call('volunteerGateway', Object.assign({}, payload, { action:'saveFoodCampaign' })).then(normalize).then(result => { invalidate(); return result; }); }
module.exports = { read, editor, save };
