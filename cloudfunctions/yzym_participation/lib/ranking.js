const { root: storageRoot } = require('./storage-config');
const TZ = 8 * 60 * 60 * 1000;
const { approvedNickname } = require('./nickname-safety');
function periodWindow(period, now = new Date()) {
  const china = new Date(now.getTime() + TZ);
  let start;
  if (period === 'week') start = Date.UTC(china.getUTCFullYear(), china.getUTCMonth(), china.getUTCDate() - (china.getUTCDay() + 6) % 7);
  else start = Date.UTC(china.getUTCFullYear(), china.getUTCMonth(), 1);
  const end = period === 'week' ? start + 7 * 24 * 60 * 60 * 1000 : Date.UTC(china.getUTCFullYear(),china.getUTCMonth()+1,1);
  return { start:new Date(start-TZ), end:new Date(end-TZ) };
}
function createRanking(runtime) {
  const {db,collection,tableName,cloud} = runtime;
  const _ = db.command, $ = _.aggregate;
  function pipeline(window) {
    return collection('contribution_events').aggregate()
      .match({eligible:true,deletedAt:null,revokedAt:null,approvedAt:_.gte(window.start).and(_.lt(window.end))})
      .lookup({from:tableName('cat_photos'),localField:'photoId',foreignField:'_id',as:'photo'})
      .unwind('$photo')
      .match({'photo.status':'approved','photo.isValidContribution':true,'photo.deletedAt':null,$expr:$.and([
        $.eq(['$ownerUserId','$photo.ownerUserId']),
        // 只对带有新复核标记的自审照片加验。历史凭据和非自审照片沿用原规则。
        $.or([
          $.and([$.eq([$.ifNull(['$contributionReviewStatus','']),'']), $.eq([$.ifNull(['$photo.contributionReviewStatus','']),''])]),
          $.and([
            $.eq(['$contributionReviewStatus','approved']), $.eq(['$photo.contributionReviewStatus','approved']),
            $.eq(['$ownerUserId','$photo.reviewerUserId']), $.eq(['$fileHash','$photo.fileHash']),
            $.eq([$.ifNull(['$photo.duplicateOfPhotoId','']),'']),
            $.neq([$.ifNull(['$contributionReviewerUserId','']),'']), $.neq(['$contributionReviewerUserId','$ownerUserId']),
            $.eq(['$contributionReviewerUserId','$photo.contributionReviewerUserId']),
            $.neq([$.ifNull(['$contributionReviewLogId','']),'']), $.eq(['$contributionReviewLogId','$photo.contributionReviewLogId'])
          ])
        ])
      ])})
      .group({_id:'$photoId',ownerUserId:$.first('$ownerUserId'),approvedAt:$.min('$approvedAt')})
      .group({_id:'$ownerUserId',validPhotoCount:$.sum(1),firstApprovedAt:$.min('$approvedAt')})
      .lookup({from:tableName('users'),localField:'_id',foreignField:'_id',as:'profile'})
      .unwind('$profile')
      .match({'profile.status':'active','profile.deletedAt':null,'profile.role':_.in(['user','volunteer','super_volunteer'])});
  }
  // Uploaded avatars stay private until the owner explicitly enables leaderboard display.
  // The owner can always see their own avatar; no file IDs are returned to the client.
  async function avatarUrls(rows, identity) {
    const result = new Map();
    const allowed = user => user && user.status === 'active' && user.deletedAt === null &&
      (user._id === identity.userId || user.rankingAvatarConsent === true);
    const candidates = rows.map(row => row.profile).filter(user => allowed(user) && user.avatarFileId && user.avatarUploadSessionId);
    if (!candidates.length || !cloud || !cloud.getTempFileURL) return result;
    try {
      const sessions = await collection('upload_sessions').where({_id:_.in(candidates.map(u => u.avatarUploadSessionId))}).limit(50).get();
      const files = candidates.filter(user => {
        const session = sessions.data.find(s => s._id === user.avatarUploadSessionId);
        const prefix = storageRoot + 'yzym/sealed/' + user._id + '/' + user.avatarUploadSessionId + '/';
        return session && session.ownerUserId === user._id && session.purpose === 'avatar' && session.deletedAt === null &&
          session.status === 'consumed' && session.consumedByType === 'user_profile' && session.consumedById === user._id &&
          session.sealedFileId === user.avatarFileId && session.contentHash === user.avatarContentHash &&
          /^[a-f0-9]{64}$/.test(user.avatarContentHash || '') && user.avatarFileId.startsWith(prefix) &&
          /^[a-f0-9]{32}\.(jpg|png)$/.test(user.avatarFileId.slice(prefix.length));
      });
      if (!files.length) return result;
      const response = await cloud.getTempFileURL({fileList:files.map(u => ({fileID:u.avatarFileId,maxAge:60}))});
      // Consent, account state or avatar may change while storage signs the URLs.
      const latest = await collection('users').where({_id:_.in(files.map(u => u._id))}).limit(50).get();
      for (const user of files) {
        const current = latest.data.find(u => u._id === user._id);
        if (!allowed(current) || current.avatarFileId !== user.avatarFileId || current.avatarContentHash !== user.avatarContentHash || current.avatarUploadSessionId !== user.avatarUploadSessionId) continue;
        const file = (response.fileList || []).find(f => f.fileID === user.avatarFileId && f.status === 0);
        try {
          const url = new URL(file && file.tempFileURL);
          if (url.protocol === 'https:' && !url.username && !url.password) result.set(user._id,url.href);
        } catch (_) { /* Unavailable avatars use the default artwork. */ }
      }
    } catch (_) { /* Avatar failure must not hide contribution counts. */ }
    return result;
  }
  async function load(period, identity) {
    const window = periodWindow(period);
    const [head, own] = await Promise.all([
      pipeline(window).sort({validPhotoCount:-1,firstApprovedAt:1,_id:1}).limit(50).end(),
      pipeline(window).match({_id:identity.userId}).limit(1).end()
    ]);
    const avatars = await avatarUrls(head.list, identity);
    let previousCount = null, rank = 0;
    const items = head.list.map((row,index) => {
      if (row.validPhotoCount !== previousCount) rank = index + 1;
      previousCount = row.validPhotoCount;
      const consent = row.profile.rankingConsent === true && approvedNickname(row.profile);
      return {rank,validPhotoCount:row.validPhotoCount,avatarUrl:avatars.get(row._id) || '',nickname:consent ? String(row.profile.nickname || '校园观察者').slice(0,30) : '校园观察者',
        publicContributorId:consent && /^contributor_[a-f0-9]{32}$/.test(row.profile.publicContributorId || '') ? row.profile.publicContributorId : '',
        isMine:row._id === identity.userId};
    });
    const me = own.list[0];
    let myRank = null;
    if (me) {
      const ahead = await pipeline(window).match({validPhotoCount:_.gt(me.validPhotoCount)}).count('higher').end();
      myRank = (ahead.list[0] ? ahead.list[0].higher : 0) + 1;
    }
    return {period,startsAt:window.start.toISOString(),endsAt:window.end.toISOString(),items,
      my:{rank:myRank,validPhotoCount:me ? me.validPhotoCount : 0},maxDisplayed:50,tieRule:'equal_count_same_rank',timeBasis:'approved_at',timezone:'Asia/Shanghai'};
  }
  return {load};
}
module.exports = {periodWindow,createRanking};
