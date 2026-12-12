// 权限的唯一后端来源。修改后运行 npm run sync:cloud，同步到每个独立部署包。
const BASE = ["browse", "photo.submit", "observation.submit", "newCat.submit", "ranking.read", "application.submit", "self.read", "feedback.submit"];
const VOLUNTEER = ["photo.review", "newCat.review", "cat.edit", "location.edit", "timeline.edit", "observation.review", "feedback.process"];
const SUPER = ["application.review", "volunteer.manage", "announcement.publish", "permission.assign"];
const ROLES = ['user', 'volunteer', 'super_volunteer'];
function validUser(user) { return !!user && user.status === 'active' && ROLES.indexOf(user.role) >= 0; }
function effectivePermissions(user) {
  if (!validUser(user)) return [];
  if (user.role === 'super_volunteer') return BASE.concat(VOLUNTEER, SUPER);
  if (user.role === 'volunteer') {
    const granted = Array.isArray(user.permissions) ? user.permissions : [];
    return BASE.concat(VOLUNTEER.filter(permission => granted.indexOf(permission) >= 0));
  }
  return BASE.slice();
}
function can(user, permission) { return effectivePermissions(user).indexOf(permission) >= 0; }
function isVolunteer(user) { return validUser(user) && (user.role === 'volunteer' || user.role === 'super_volunteer'); }
module.exports = { BASE, VOLUNTEER, SUPER, ROLES, validUser, can, isVolunteer, effectivePermissions };
