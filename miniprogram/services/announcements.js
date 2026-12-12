const review = require('./review');
const cloud = require('./cloud');
const privateUpload = require('./private-upload');
const saved = require('./announcement-save');
async function publish(payload) { await review.ensureProfile(); return cloud.call('volunteerGateway', Object.assign({}, payload, { action: 'publishAnnouncement' })); }
async function upload(photo, onProgress) { await review.ensureProfile(); return privateUpload.upload({ filePath: photo.filePath, purpose: 'announcement', requestKey: photo.requestKey, onProgress }); }
async function operation(action, payload) { await review.ensureProfile(); return cloud.call('volunteerGateway', Object.assign({}, payload, { action })); }
module.exports = { publish, upload,
  list: payload => operation('listAnnouncementsForMaintenance', payload),
  get: id => operation('getAnnouncementForMaintenance', { id }),
  history: payload => operation('announcementHistory', payload),
  edit: saved.save,
  confirmEdit: saved.confirm,
  withdraw: payload => operation('withdrawAnnouncement', payload),
  cleanup: id => operation('cleanupAnnouncementPhotos', { id })
};
