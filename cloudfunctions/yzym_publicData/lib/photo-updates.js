const WEEK = 7 * 24 * 60 * 60 * 1000;

// 仅收藏页按需读取。一次聚合覆盖本批档案，不分页加载照片或签发额外图片链接。
async function withPhotoUpdates(runtime, cats, now = new Date()) {
  if (!cats.length) return [];
  const { collection, db, asIso } = runtime;
  const _ = db.command, $ = _.aggregate;
  const ids = cats.map(cat => cat._id), start = new Date(now.getTime() - WEEK);
  const result = await collection('cat_photos').aggregate()
    .match({ catId: _.in(ids), status: 'approved', deletedAt: null, approvedAt: _.lte(now) })
    .group({ _id: '$catId', latestApprovedAt: $.max('$approvedAt'),
      recentCount: $.sum($.cond({ if: $.gte(['$approvedAt', start]), then: 1, else: 0 })) })
    .limit(ids.length).end();
  // 汇总结束后重查档案状态，已撤回的档案不返回摘要或封面。
  const current = await collection('cats').where({ _id: _.in(ids), visibility: 'published', deletedAt: null }).limit(ids.length).get();
  const visible = new Set(current.data.map(cat => cat._id));
  const updates = new Map(result.list.map(row => [row._id, row]));
  return cats.filter(cat => visible.has(cat._id)).map(cat => {
    const summary = updates.get(cat._id);
    return Object.assign({}, cat, { photoUpdates: {
      latestApprovedAt: summary ? asIso(summary.latestApprovedAt) : null,
      recentCount: summary && Number.isSafeInteger(summary.recentCount) && summary.recentCount > 0 ? summary.recentCount : 0,
      asOf: now.toISOString(), windowDays: 7
    } });
  });
}

module.exports = { withPhotoUpdates };
