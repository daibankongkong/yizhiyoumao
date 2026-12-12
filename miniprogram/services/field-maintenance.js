const review = require('./review');
const cloud = require('./cloud');
async function invoke(action, payload) { await review.ensureProfile(); return cloud.call('volunteerGateway', Object.assign({}, payload, { action })); }
module.exports = {
  listCats: (kind, cursor) => invoke(kind === 'location' ? 'listLocationCats' : 'listTimelineCats', { cursor: cursor || null }),
  getLocation: id => invoke('getLocationForMaintenance', { id }),
  editLocation: payload => invoke('editLocation', payload),
  listTimeline: (catId, cursor) => invoke('listTimelineForMaintenance', { catId, cursor: cursor || null }),
  editTimeline: payload => invoke('editTimeline', payload)
};
