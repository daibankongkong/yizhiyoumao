const review = require('./review');
const cloud = require('./cloud');
async function invoke(action, payload) {
  await review.ensureProfile();
  return cloud.call('volunteerGateway', Object.assign({}, payload, { action }));
}
module.exports = {
  listCats: cursor => invoke('listCatsForMaintenance', { cursor: cursor || null }),
  getCat: id => invoke('getCatForMaintenance', { id }),
  editCat: payload => invoke('editCat', payload)
};
