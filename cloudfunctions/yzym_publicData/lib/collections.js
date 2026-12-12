// 同一 CloudBase 环境中的新版命名空间。逻辑集合名仍使用 users、cats 等。
const PREFIX = 'yzym_';
const EXPECTED_APP_ID = process.env.EXPECTED_APP_ID || 'wx0000000000000000';
const LOGICAL_NAMES = ["users", "cats", "cat_photos", "observations", "announcements", "cat_locations", "cat_timeline", "new_cat_reports", "ai_results", "volunteer_applications", "campus_maps", "upload_sessions", "review_logs", "contribution_events", "feedback", "notification_jobs"];
function tableName(name) {
  if (LOGICAL_NAMES.indexOf(name) < 0) throw new Error('Unknown collection');
  return PREFIX + name;
}
module.exports = { PREFIX, EXPECTED_APP_ID, LOGICAL_NAMES, tableName };
