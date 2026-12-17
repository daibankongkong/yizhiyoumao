const runtime = require('./lib/runtime');
runtime.notifications = require('./lib/notification-queue').createNotifications(runtime);
runtime.storageLedger = require('./lib/storage-ledger').createStorageLedger(runtime);
const { policy, fault, currentUser, requirePermission, endpoint } = runtime;
const reviews = require('./lib/reviews').createReviews(runtime, { onPerformance: timing => console.info('[review-image-performance]', timing) });
const roles = require('./lib/roles').createRoles(runtime);
const maintenance = require('./lib/maintenance').createMaintenance(runtime);
const locations = require('./lib/locations').createLocations(runtime);
const timeline = require('./lib/timeline').createTimeline(runtime);
const announcements = require('./lib/announcements').createAnnouncements(runtime);
const withdrawals = require('./lib/content-withdrawals').createContentWithdrawals(runtime);
const photoReassignment = require('./lib/photo-reassignment').createPhotoReassignment(runtime);
const storageMaintenance = require('./lib/storage-maintenance').createStorageMaintenance(runtime);
const submissionSettings = require('./lib/submission-settings').createSubmissionSettings(runtime);
const reviewActions = ['queueCounts', 'listQueue', 'getReview', 'reviewImage', 'checkReviewImage', 'reviewPhoto', 'reviewNewCat', 'reviewContribution', 'reviewObservation', 'processFeedback'];
const actions = {
  reviewPhoto: 'photo.review', reviewNewCat: 'newCat.review', editCat: 'cat.edit',
  editLocation: 'location.edit', editTimeline: 'timeline.edit', reviewObservation: 'observation.review',
  processFeedback: 'feedback.process', reviewApplication: 'application.review',
  manageVolunteer: 'volunteer.manage', publishAnnouncement: 'announcement.publish', assignPermission: 'permission.assign'
};
exports.main = endpoint('volunteerGateway', async event => {
  const auth = await currentUser(), { user } = auth;
  if (!policy.isVolunteer(user)) throw fault('FORBIDDEN', '需要志愿者权限');
  if (event.action === 'getFoodCampaign') return require('./lib/food-campaign').createFoodCampaign(runtime).editor(auth);
  if (event.action === 'saveFoodCampaign') return require('./lib/food-campaign').createFoodCampaign(runtime).save(event, auth);
  if (event.action === 'getSiteInformation') return require('./lib/site-information').createSiteInformation(runtime).editor(auth, event.section);
  if (event.action === 'saveSiteInformation') return require('./lib/site-information').createSiteInformation(runtime).save(event, auth);
  if (event.action === 'getSubmissionSettings') return submissionSettings.editor(auth);
  if (event.action === 'saveSubmissionSettings') return submissionSettings.save(event, auth);
  if (event.action === 'capabilities') return { role: user.role, permissions: policy.effectivePermissions(user),
    canReviewContributions: policy.can(user, 'photo.review') || policy.can(user, 'newCat.review') };
  if (reviewActions.includes(event.action)) return reviews.handle(event, auth);
  if (roles.supports(event.action)) return roles.handle(event, auth);
  if (maintenance.supports(event.action)) { requirePermission(user, 'cat.edit'); return maintenance.handle(event, auth); }
  if (locations.supports(event.action)) { requirePermission(user, 'location.edit'); return locations.handle(event, auth); }
  if (timeline.supports(event.action)) { requirePermission(user, 'timeline.edit'); return timeline.handle(event, auth); }
  if (announcements.supports(event.action)) { requirePermission(user, 'announcement.publish'); return announcements.handle(event, auth); }
  if (withdrawals.supports(event.action)) return withdrawals.handle(event, auth);
  if (photoReassignment.supports(event.action)) return photoReassignment.handle(event, auth);
  if (storageMaintenance.supports(event.action)) return storageMaintenance.handle(event, auth);
  const permission = actions[event.action];
  if (!permission) throw fault('INVALID_ACTION', '不支持此操作');
  requirePermission(user, permission);
  // 未开放的写动作仍拒绝执行。
  throw fault('NOT_IMPLEMENTED', '此功能将在后续阶段开放');
});
